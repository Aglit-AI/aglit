import type {WindowsSourceDependencies} from '../controller-support/customer-windows-development-contract';
import type {CustomerHostInstallationMediaAdapter} from '../../host-setup-shared/src/contracts/customer-host-platform-adapter';
import type { ComputerSetupResources } from '../../host-setup-shared/src/contracts/customer-computer-resources';
import path from 'node:path';
import { acquireCustomerWindowsIso,rememberCustomerWindowsIso } from './customer-windows-iso';
import type {CustomerWindowsIsoDownload} from './customer-windows-iso';
import { customerWindowsHostPlatform, customerWindowsEngineReady, type CustomerHostPlatform } from '../controller-support/customer-host-platform';
import {createCustomerWindowsCustody} from './customer-windows-custody';
import { readCustomerWindowsNativeFacts, readCustomerWindowsNativeOwner, openCustomerWindowsFeatures } from './customer-windows-native';
import {CustomerWindowsGuestRuntime,type CustomerWindowsDevelopmentApplication} from './customer-windows-guest-runtime';
import type {CustomerWindowsStorage} from '../controller-support/customer-windows-record-storage';
import {createCustomerWindowsAccounts} from '../controller-support/customer-windows-accounts';
import { CUSTOMER_WINDOWS_DOWNLOAD_URL, CUSTOMER_WINDOWS_ISO_SHA256 } from './customer-windows-acquisition';
import {customerLocalProviders, type CustomerLocalDraft} from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import {parseCustomerLocalDraft} from '../controller-support/customer-local-setup-storage';
import {isCustomerWindowsConfiguredEmployeeId,customerWindowsPreservedRootEmployeeId} from '../../host-setup-shared/src/contracts/customer-windows-configured-agent';
import {customerHostStartupAction,customerHostUnfinishedSetupCheckpoint,closeCustomerHostVm,CustomerHostStartupRecoveryError,type CustomerHostVmCloseIntent,type CustomerHostVmLifecycleState} from '../../host-setup-shared/src/contracts/customer-host-vm-lifecycle';
import type { CustomerNativeVmControls } from '../controller-support/customer-host-vm-control';
import type {CustomerHostVmControlState} from '../../host-setup-shared/src/contracts/customer-host-vm-control';
import {createCustomerWindowsDiskGrowth} from '../controller-support/customer-windows-disk-growth';

export interface CustomerWindowsSetupState {
  platform: CustomerHostPlatform;
  engine: 'missing' | 'ready' | 'verification-unavailable';
  vm: {state:'new'|'creating'|'setup'|'enrolled';creationRetryAvailable?:boolean;vmId?:string;phase?:string;downloadedBytes?:number;guestPower?:'running'|'stopped';selectionLocked:boolean;runtime?:{state:'stopped'|'starting'|'ready'|'error';error?:string};configuration?:{state:'installed'|'bootstrapping'|'waiting-for-codex-installation'|'ready'|'error';employeeId?:string}};
  configurationAvailable:boolean;
  providerChoicesEditable:boolean;
}
export interface CustomerWindowsSetupDependencies {
  /** Native caller only; development keeps the VM and Host in the background. */
  backgroundVm?: true;
  developmentApplication?:CustomerWindowsDevelopmentApplication;
  developmentSource?:WindowsSourceDependencies;
  profile: string;
  protectedStorage:CustomerWindowsStorage;
  prepareGuest?:(connection:Awaited<ReturnType<CustomerWindowsGuestRuntime['getProviderSetupConnection']>>,signal:AbortSignal)=>Promise<void>;
  configureGuest?:(connection:Awaited<ReturnType<CustomerWindowsGuestRuntime['getConnection']>>,signal:AbortSignal)=>Promise<{employeeId?:string;preservedRoot?:true}>;
  accounts?:ReturnType<typeof createCustomerWindowsAccounts>;
  assertRuntime(): void;
  assertConsent(action:'prepare-windows'|'create-mini-computer'|'open-mini-computer'|'stop-mini-computer'|'install-windows-in-mini-computer'|'bootstrap-mini-computer'|'change-mini-computer-description',vmId?:string):Promise<void>;
  selectWindowsIso(): Promise<string|null>;
  downloadWindowsIso?(signal:AbortSignal):Promise<CustomerWindowsIsoDownload>;
  /** Main-only independently admitted vendor media; no renderer path selector. */
  installationMedia?:CustomerHostInstallationMediaAdapter;
  /** Native shell.openExternal, only this factory's fixed Microsoft HTTPS page. */
  openExternal(url:string):Promise<void>;
  onDownloadProgress?(downloadedBytes:number):void;
  connectGuest?:(connection:Awaited<ReturnType<CustomerWindowsGuestRuntime['getConnection']>>)=>Promise<void>;
  disconnectGuest?:()=>Promise<unknown>;
  assertControlActive?():void;
}
/** Root mounts this only behind first-party native IPC, not public account APIs. */
export function createCustomerWindowsSetup(deps:CustomerWindowsSetupDependencies) {  let imageSource: 'automatic' | 'downloaded' = 'automatic';
  let owner: {sid:string;hostBinding:string}|undefined;
  let operation:AbortController|undefined,operationClosed:Promise<void>|undefined;
  let operationSettled: Promise<void> = Promise.resolve();
  let downloadingWindows = false, downloadedBytes = 0;
  let activationPhase:string|undefined;
  const reportActivation=(phase:string)=>{activationPhase=phase;if(deps.developmentApplication)console.log('Host computer setup: '+phase);};
  let nativeVmControl = false;
  const live = async () => {
    deps.assertRuntime();
    const facts = await readCustomerWindowsNativeFacts();
    if (owner && (owner.sid !== facts.sid || owner.hostBinding !== facts.hostBinding)) throw new Error('Original Windows user and physical computer required');
    owner ??= {sid:facts.sid,hostBinding:facts.hostBinding};
    return facts;
  };
  const {custody,engine:vmEngine} = createCustomerWindowsCustody({profile:deps.profile,assertRuntime:() => {deps.assertRuntime();if(nativeVmControl)deps.assertControlActive?.();if(operation?.signal.aborted)throw new Error('Mini computer setup cancelled');},
    assertConsent:async (action,vmId) => {
      if (nativeVmControl && (action === 'open-mini-computer' || action === 'stop-mini-computer')) { await live(); return; }
      await deps.assertConsent(action,vmId);
    },
    selectWindowsImage: async () => {
      await live();
      const signal=operation?.signal;if(!signal)throw Error('Owned native media setup required');
      const media=await deps.installationMedia?.selectInstallationMedia(signal);
      const acquired=()=>{downloadingWindows=false;reportActivation('Creating your mini computer…');};
      await live();if(media){if(media.platform!=='windows'||media.sha256!==CUSTOMER_WINDOWS_ISO_SHA256||media.bytes!==9047330816)throw Error('Reviewed official Windows media required');acquired();return{path:media.path,sha256:media.sha256};}
      const selected=imageSource==='downloaded'?await deps.selectWindowsIso():null;
      if(selected)reportActivation('Verifying your Windows download…');
      const file = imageSource === 'downloaded' ? selected&&await rememberCustomerWindowsIso({
        profile:deps.profile,file:selected,assertRuntime:deps.assertRuntime,assertLive:async()=>{await live();},signal:operation!.signal,
      }) : await acquireCustomerWindowsIso({
        profile: deps.profile, assertRuntime: deps.assertRuntime, assertLive: async () => { await live(); },
        signal: operation!.signal, progress: bytes => { downloadedBytes = bytes; deps.onDownloadProgress?.(bytes); },
        download:deps.downloadWindowsIso,
      });
      if(file)acquired();
      return file ? {path:file,sha256:CUSTOMER_WINDOWS_ISO_SHA256} : null;
    }});
  const runtime=new CustomerWindowsGuestRuntime({developmentApplication:deps.developmentApplication,developmentSource:deps.developmentSource,custody,storage:deps.protectedStorage,assertRuntime:() => {deps.assertRuntime();if(nativeVmControl)deps.assertControlActive?.();if(operation?.signal.aborted)throw new Error('Mini computer setup cancelled');}});
  const diskGrowth=vmEngine==='openvmm'?createCustomerWindowsDiskGrowth(deps.profile,custody,()=>runtime.readHostControlOwner()):undefined;
  let diskLayoutCapability:Promise<boolean>|undefined;
  const openOriginal=custody.open.bind(custody);
  custody.open=async(display,signal)=>{diskLayoutCapability=undefined;await diskGrowth?.apply(signal);await openOriginal(display,signal);};
  let configuration:CustomerWindowsSetupState['vm']['configuration'];
  const engineState = async ():Promise<CustomerWindowsSetupState['engine']> => {
    try {const facts=await live();return customerWindowsEngineReady(facts,vmEngine)?'ready':'missing';}
    catch{return 'verification-unavailable';}
  };
  const exclusive = async <T>(action:(signal:AbortSignal)=>Promise<T>):Promise<T> => {
    if (operation) throw new Error('Mini computer setup is already active');
    const current = new AbortController(); operation = current;
    let settle!: () => void;
    operationSettled = new Promise<void>(resolve => { settle = resolve; }); operationClosed=operationSettled;
    try { await live(); return await action(current.signal); }
    finally { if (operation === current) { operation = undefined; operationClosed=undefined; activationPhase=undefined; } settle(); }
  };
  const startupCheckpoint=async()=>{
    const checkpoint=await runtime.activationCheckpoint();
    return checkpoint?.employeeId&&['installed','ready'].includes(checkpoint.state)&&await runtime.signInConfigured()
      ?{state:'configured' as const,employeeId:checkpoint.employeeId}:await runtime.hasRecordedUnfinishedActivationFailure()?customerHostUnfinishedSetupCheckpoint(checkpoint,false):checkpoint?{state:'uncertain' as const}:{state:'new' as const};
  };
  const configured = async () => {
    const checkpoint = await runtime.activationCheckpoint();
    return Boolean(checkpoint?.employeeId && ['installed', 'ready'].includes(checkpoint.state) && await runtime.signInConfigured());
  };
  const powerState=()=>custody.powerState?custody.powerState():custody.readControlState();
  const stopOriginal = async (signal: AbortSignal, disconnect?: () => Promise<unknown>) => {
    diskLayoutCapability=undefined;
    await runtime.closeDevelopmentSource();
    await custody.stop(disconnect);
    const deadline = Date.now() + 75000;
    for (;;) {
      if (signal.aborted) throw Error('Original VM stop cancelled');
      if ((await custody.readResources()).stopped) return;
      if (Date.now() >= deadline) throw Error('Original graceful VM stop remains unconfirmed');
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  };
  const vmControls: CustomerNativeVmControls = {
    async owner() {
      // A read-only custody witness needs a fresh native principal and machine
      // binding, not the full WHP/edition/processor capability probe. VM effects
      // still use live() and retain their complete platform admission.
      deps.assertRuntime();
      const current = await readCustomerWindowsNativeOwner();
      deps.assertRuntime();
      if (owner && (owner.sid !== current.sid || owner.hostBinding !== current.hostBinding)) throw Error('Original Windows user and physical computer required');
      const enrollment = await runtime.readHostControlOwner();
      if (enrollment.hostBinding !== current.hostBinding) throw Error('Original native guest host binding required');
      owner ??= current;
      return { installationId: enrollment.installationId, hostBinding: enrollment.hostBinding,
        vmId: enrollment.vmId, enrollmentRevision: enrollment.enrollmentRevision };
    },
    async state() {
      await live();
      const power = await custody.readControlState();
      const ready = await configured();
      let disk:CustomerHostVmControlState['disk'];
      if(ready&&diskGrowth){try{
        disk=await diskGrowth.state();
        if(disk.canResize&&!operation&&power==='running'){
          diskLayoutCapability??=runtime.diskGeometry(false).then(geometry=>geometry.expandable,()=>false);
          disk={...disk,canResize:await diskLayoutCapability};
        }
        if(operation||power!=='running')disk={...disk,canResize:false};
      }catch{/* Missing or uncertain native capacity stays unavailable. */}}
      return { state: operation ? 'starting' : power,
        canStart: !operation && power === 'stopped' && ready,
        canStop: !operation && power === 'running' && ready,
        canRestart: !operation && power === 'running' && ready,...(disk?{disk}:{}) };
    },
    resizeDisk:(diskGB,requestId)=>exclusive(async signal=>{
      deps.assertControlActive?.();if(!diskGrowth||!await configured()||await custody.readControlState()!=='running')throw Error('Original running configured OpenVMM guest required');
      nativeVmControl=true;
      try{await diskGrowth.queue(diskGB,requestId,await runtime.diskGeometry(false,signal));}
      finally{nativeVmControl=false;}
    }),
    execute: (command, expiresAt) => exclusive(async signal => {
      deps.assertControlActive?.();
      if (!await configured()) throw Error('Existing configured native guest required');
      if (expiresAt !== undefined && Date.now() >= expiresAt) throw Error('Native VM control intent expired');
      nativeVmControl = true;
      try {
        if (command !== 'start') await stopOriginal(signal, deps.disconnectGuest);
        if (command !== 'stop') {
          const original=await custody.ownerRecord();
          await custody.open(deps.backgroundVm?'headless':'separate',signal);
          await runtime.waitForEnrollment(signal);
          await diskGrowth?.complete((expand,expected)=>runtime.diskGeometry(expand,signal,expected));
          // Windows/Desktop owns its installed software startup and recovery.
          // Reconnect only: no original Desktop inventory or guest tool checks.
          const reconnectDeadline=Date.now()+60000;
          for (;;) {
            deps.assertControlActive?.();
            if(Date.now()>=reconnectDeadline)throw Error('The original mini computer could not reconnect; its apps, accounts and history were preserved');
            if (signal.aborted) throw Error('Original VM start cancelled');
            if(JSON.stringify(await custody.ownerRecord())!==JSON.stringify(original))throw Error('Original mini computer changed');
            if(await custody.readControlState()!=='running')throw Error('Original mini computer stopped before reconnecting');
            try {
              const connection = await runtime.getConnection();
              await deps.connectGuest?.(connection); return;
            }
            catch { signal.throwIfAborted(); }
            await new Promise(resolve => setTimeout(resolve, 1000));
          }
        }
      } finally { nativeVmControl = false; }
    }),
  };
  let stopping: Promise<void> | undefined;
  const cancelAndStop = (allowInactiveForHostClose = false): Promise<void> => stopping ??= (async () => {
      operation?.abort();await runtime.closeDevelopmentSource();await operationSettled;
      await live();
      const saved = await custody.savedState();
      // Creation cannot boot until custody reaches setup. A new, interrupted,
      // or already stopped VM needs no ACPI request during ordinary app quit.
      if (saved.state === 'setup' && (await custody.inspect()).runtime === 'running'){
        // Native Host cleanup has already disabled control ingress. Its original
        // owner/custody checks still apply; this selector is never read from IPC.
        nativeVmControl=!allowInactiveForHostClose;
        try{await exclusive(signal => stopOriginal(signal, deps.disconnectGuest));}
        finally{nativeVmControl=false;}
      }
  })().finally(() => { stopping = undefined; });
  const lifecycleState=async():Promise<CustomerHostVmLifecycleState>=>{
    await live();
    return{state:await powerState(),suspend:'unsupported',limitation:'unverified-saved-state'};
  };
  const assertHostCloseAvailable=async()=>{
    await live();
    if(custody.save)return;
    const saved=await custody.savedState();
    if(saved.state==='new'&&saved.vmId===undefined&&custody.assertNeverCreated){await custody.assertNeverCreated();return;}
    if(await powerState()!=='stopped')throw Object.assign(Error('Suspend is unavailable for this mini computer. Stop it before closing Aglit.'),{code:'AGLIT_GUEST_SUSPEND_UNAVAILABLE'});
  };
  const closeOriginalVm=(intent:CustomerHostVmCloseIntent)=>closeCustomerHostVm(intent,{
    save:async()=>{await assertHostCloseAvailable();operation?.abort();await runtime.closeDevelopmentSource();await operationSettled;await live();
      const saved=await custody.savedState();
      if(saved.state==='new'&&saved.vmId===undefined&&custody.assertNeverCreated){
        // Missing metadata alone cannot prove that no disk or engine exists.
        // Only the native empty-custody witness may skip VM power operations.
        await custody.assertNeverCreated();await deps.disconnectGuest?.();return;
      }
      if(custody.save){await custody.save(deps.disconnectGuest);return;}
      if(await powerState()!=='stopped')throw Error('Suspend is unavailable for this mini computer. Stop it before closing Aglit.');
      await deps.disconnectGuest?.();},
    stop:cancelAndStop,
  });
  return {
    deleteComputer: custody.deleteComputer ? async () => {
      if(operation)throw Error('Finish the current computer action first');
      await cancelAndStop(); await deps.disconnectGuest?.();
      await custody.deleteComputer!(); configuration=undefined;diskLayoutCapability=undefined;
    } : undefined,
    vmControls,vmEngine,closeOriginalVm,startupCheckpoint,assertHostCloseAvailable,
    lifecycle:{readState:lifecycleState,prepareSuspendMode:lifecycleState,
      suspendComputer:async()=>{await closeOriginalVm('host-close');return lifecycleState();},
      resumeComputer:async()=>{await vmControls.execute('start');return lifecycleState();}},
    assertSelectionIdle() { if (operation) throw Error('Finish the current computer action first'); },
    progress: () => ({...(activationPhase?{phase:activationPhase}:{}),...(downloadingWindows?{downloadedBytes}:{})}),
    async getState():Promise<CustomerWindowsSetupState> {
      const facts = await live();
      const platform = customerWindowsHostPlatform(facts,vmEngine);
      const engine = customerWindowsEngineReady(facts,vmEngine)?'ready' as const:'missing' as const;
      const admitted = platform.supported && platform.os === 'windows' && platform.preparation === 'ready' && engine === 'ready';
      const saved=admitted ? await custody.inspect() : await custody.savedState();
      const guestState=saved.state==='setup' ? await runtime.state() : 'unprepared';
      if(guestState==='enrolled')configuration=await runtime.activationCheckpoint()??configuration;
      // A retained checkpoint describes the interrupted attempt, not a live worker.
      // Offer recovery after Host restart instead of showing an endless busy state.
      if(configuration?.state==='bootstrapping'&&!operation)configuration={state:'error'};
      const selectionLocked=!!configuration&&!(configuration.state==='installed'&&!configuration.employeeId);
      const creationRetryAvailable=!operation&&(saved.state==='creating'||
        saved.state==='setup'&&guestState==='unprepared'&&'runtime' in saved&&saved.runtime==='stopped')&&await custody.canResumeCreation();
      const vm:CustomerWindowsSetupState['vm']={creationRetryAvailable,state:guestState==='enrolled'?'enrolled':saved.state,vmId:saved.vmId,selectionLocked,
        ...(downloadingWindows ? {state:'creating' as const,phase:'Downloading and verifying Windows…',downloadedBytes} : {}),
        ...(guestState==='installing-windows'?{phase:'runtime' in saved&&saved.runtime==='stopped'?'windows-installation-stopped':'installing-windows'}:{}),
        ...('runtime' in saved&&(saved.runtime==='running'||saved.runtime==='stopped')?{guestPower:saved.runtime,runtime:{state:saved.runtime==='stopped'?'stopped' as const:configuration?.state==='installed'||configuration?.state==='ready'?'ready' as const:operation?'starting' as const:configuration?.state==='error'?'error' as const:'stopped' as const}}:{}),...(configuration?{configuration}: {}),...(operation&&activationPhase?{phase:activationPhase}:{})};
      return {platform,engine,vm,configurationAvailable:typeof deps.configureGuest==='function',providerChoicesEditable:!operation&&(!configuration||(configuration.state==='installed'&&!configuration.employeeId))};
    },
    saveChoices:(next:CustomerLocalDraft,current:CustomerLocalDraft|null,save:()=>Promise<unknown>,recoveryRequired=false) => exclusive(async () => {
      next=parseCustomerLocalDraft(next);current=current?parseCustomerLocalDraft(current,{allowIncomplete:true}):null;
      const modelChoices=(draft:CustomerLocalDraft)=>[[...draft.providers].sort(),draft.primaryProvider,draft.model,draft.modelSource];
      const canonical=(draft:CustomerLocalDraft)=>JSON.stringify([draft.employeeName,modelChoices(draft),draft.systemPrompt]);
      if(!recoveryRequired&&current&&canonical(next)===canonical(current))return current;
      const saved=await custody.savedState();
      if(saved.state==='setup'){
        const checkpoint=await runtime.activationCheckpoint();
        if(checkpoint&&!(checkpoint.state==='installed'&&!checkpoint.employeeId)){
          const actual=await custody.inspect();
          const sameModels=current&&JSON.stringify(modelChoices(next))===JSON.stringify(modelChoices(current));
          if(!('runtime' in actual)||actual.runtime!=='stopped'||!sameModels)throw new Error('Keep the existing AI choices to retry; shut down the mini computer before editing its description');
          await deps.assertConsent('change-mini-computer-description',saved.vmId);
          await runtime.markDescriptionPending();configuration={state:'error'};
        }
      }
      return save();
    }),
    detectAccounts:async () => {
      await live();
      if (!deps.accounts) return customerLocalProviders.map(provider=>({provider,status:'unavailable' as const}));
      const saved=await custody.savedState();
      if(saved.state!=='setup')return deps.accounts.detect();
      // Setup can display an existing protected slot while its VM is off.
      // Resolving/importing credentials still independently requires a live guest.
      return deps.accounts.detectSetup(saved.vmId);
    },
    importSelectedProviders:(selected:readonly ('codex'|'claude'|'grok')[]) => exclusive(async signal => {
      if(!deps.accounts) throw new Error('Native protected provider accounts unavailable');
      const saved=await custody.savedState();
      if(saved.state!=='setup'||!saved.vmId) throw new Error('Owned mini computer setup required');
      // The account adapter independently proves a real enrolled guest, not this setup-only VM record.
      return deps.accounts.importSelected(selected,saved.vmId,signal);
    }),
    prepareWindows:() => exclusive(async () => openCustomerWindowsFeatures(() => deps.assertConsent('prepare-windows'))),
    installEngine:() => exclusive(async () => {
      const platform=customerWindowsHostPlatform(await live(),vmEngine);if(!platform.supported)throw Error('Supported native Windows virtualization required');
      await openCustomerWindowsFeatures(()=>deps.assertConsent('prepare-windows'));
      return {started:true};
    }),
    openWindowsDownload: () => exclusive(async signal => {
      await live();
      if(!deps.downloadWindowsIso){await deps.openExternal(CUSTOMER_WINDOWS_DOWNLOAD_URL);return;}
      downloadingWindows=true;downloadedBytes=0;reportActivation('Downloading and verifying Windows…');
      try{
        await acquireCustomerWindowsIso({profile:deps.profile,assertRuntime:deps.assertRuntime,assertLive:async()=>{await live();},signal,
          progress:bytes=>{downloadedBytes=bytes;deps.onDownloadProgress?.(bytes);},download:deps.downloadWindowsIso});
        reportActivation('Windows installer verified');
      }finally{downloadingWindows=false;}
    }),
    canResumeCreation:()=>custody.canResumeCreation(),
    createVm:(media: 'automatic' | 'downloaded' = 'automatic', resources?: ComputerSetupResources) => exclusive(async signal => {
      if (media !== 'automatic' && media !== 'downloaded') throw Error('Unknown Windows installer source');
      const platform=customerWindowsHostPlatform(await live(),vmEngine);if(!platform.supported)throw Error('Supported native Windows virtualization required');
      const progress=reportActivation;
      progress('Checking your computer…');
      imageSource = media;
      if(await engineState()!=='ready')throw new Error('Install the verified mini computer engine first');
      downloadingWindows = media === 'automatic'; downloadedBytes = 0;
      let created;
      try {
        const saved=await custody.savedState();
        if(saved.state==='setup'){
          if(!await custody.canResumeCreation())throw Error('Existing mini computer preserved');
          await deps.assertConsent('create-mini-computer',saved.vmId);created={vmId:saved.vmId};
        }else created=await custody.create(resources,signal);
      }
      finally { downloadingWindows = false; }
      if(!created)return null;
      await deps.assertConsent('install-windows-in-mini-computer',created.vmId);
      progress('Preparing Windows…');
      const guestState=await runtime.state(),prepared=await custody.hasPreparedInstallation();
      if(guestState==='unprepared'){if(prepared)throw Error('Original installation credentials required');await runtime.prepare(signal);}
      else if(!prepared)await runtime.resumeUnattendedPreparation(signal);
      progress('Starting your mini computer…');await custody.open(deps.backgroundVm?'headless':'separate',signal);
      // The create action owns installation through real guest integration and
      // enrollment. The renderer shows progress and can cancel this operation;
      // users do not need to guess when Windows is ready and click Connect.
      progress('waiting for Windows guest enrollment');
      await runtime.waitForEnrollment(signal);
      await diskGrowth?.complete((expand,expected)=>runtime.diskGeometry(expand,signal,expected));
      progress('Windows guest enrolled');
      return {vmId:created.vmId,state:'enrolled' as const};
    }),
    enrollVm:() => exclusive(async signal => {await runtime.enrollWhenReady(signal);return {state:'enrolled' as const};}),
    assertEnrolledVm:(vmId:string) => runtime.assertEnrolledVm(vmId),
    getConnection:() => runtime.getConnection(),
    readDevelopmentRuntimeDiagnostics:(identityOnly=false,inspectObserver=false,repairSdkPublication=false,inspectSdkDenials=false,detail:'complete'|'transfer'|'runtime-fast'|'native-controls'|'native-tabs'='complete') => runtime.readDevelopmentRuntimeDiagnostics(identityOnly,inspectObserver,repairSdkPublication,inspectSdkDenials,detail),
    originalDevelopmentGuest:()=>runtime.originalDevelopmentGuest(),
    closeDevelopmentSource:()=>runtime.closeDevelopmentSource(),
    reloadDevelopmentRuntime:(input:import('../../host-setup-shared/src/contracts/customer-windows-original-source-request').CustomerWindowsRuntimeReload)=>exclusive(()=>runtime.reloadDevelopmentRuntime(input)),
    restartDevelopmentObserver:()=>exclusive(()=>runtime.restartDevelopmentObserver()),
    resumeDevelopmentDesktop:() => exclusive(async signal=>{
      if(!deps.developmentApplication||process.env.NODE_ENV!=='development')throw Error('Original development Desktop required');
      await custody.open(deps.backgroundVm?'headless':'separate',signal);await runtime.waitForEnrollment(signal);await diskGrowth?.complete((expand,expected)=>runtime.diskGeometry(expand,signal,expected));return {state:'resumed' as const};
    }),
    refreshDevelopmentApplication:(detach:()=>Promise<void>) => exclusive(async signal=>{
      if(!await runtime.needsDevelopmentApplicationRefresh(signal))return false;
      reportActivation('Updating development Desktop…');await runtime.recordDevelopmentVendorObservation(signal);await detach();
      await runtime.installSharedApplication(signal);return true;
    }),
    hasCodexLogin:(signal:AbortSignal) => runtime.hasCodexLogin(signal),
    prepareCodexLogin:() => exclusive(async signal => {
      if (!deps.prepareGuest) throw Error('Native guest account setup unavailable');
      await deps.prepareGuest(await runtime.getProviderSetupConnection(), signal);
    }),
    readNativeReadiness:(action:'start'|'status') => exclusive(signal => runtime.readNativeReadiness(action,signal)),
    activateVm:() => exclusive(async signal => {
      if(!deps.configureGuest)throw new Error('Native guest configuration unavailable');
      try{
        const checkpoint=await startupCheckpoint();
        const action=customerHostStartupAction(checkpoint);
        if(action==='resume'){
          if(checkpoint.state!=='configured')throw new CustomerHostStartupRecoveryError();
          const original=await custody.ownerRecord();await runtime.assertEnrolledVm(original.vmId);
          const connection=await runtime.getConnection();
          if(!deps.connectGuest)throw Error('Original native guest connection unavailable');
          await deps.connectGuest(connection);signal.throwIfAborted();await runtime.assertEnrolledVm(original.vmId);
          if(JSON.stringify(await custody.ownerRecord())!==JSON.stringify(original))throw Error('Original mini computer changed during reconnect');
          return{employeeId:checkpoint.employeeId,...(checkpoint.employeeId===customerWindowsPreservedRootEmployeeId?{preservedRoot:true as const}:{})};
        }
        const enrolled=await custody.savedState();
        await deps.assertConsent('bootstrap-mini-computer',enrolled.vmId);
        reportActivation('Preparing automatic Windows sign-in…');
        await runtime.configureSignIn(async () => ({mode:'automatic'}),signal);
        reportActivation('Checking the Windows desktop session…');
        await runtime.ensureFirstDesktopSession(signal);
        await runtime.recordActivation('bootstrapping');configuration={state:'bootstrapping'};
        reportActivation('Preparing your selected Codex account…');
        if(deps.prepareGuest)await deps.prepareGuest(await runtime.getProviderSetupConnection(),signal);
        reportActivation('Installing Aglit Desktop…');
        const bootstrap=await runtime.installSharedApplication(signal);
        if(bootstrap.state==='waiting-for-codex-installation'){
          await runtime.recordActivation('waiting-for-codex-installation');configuration={state:'waiting-for-codex-installation'};
          return {state:'waiting-for-codex-installation' as const};
        }
        reportActivation('Connecting your AI and browser…');const result=await deps.configureGuest(await runtime.getConnection(),signal);
        if(result.employeeId!==undefined&&(!isCustomerWindowsConfiguredEmployeeId(result.employeeId)||
          result.employeeId===customerWindowsPreservedRootEmployeeId&&result.preservedRoot!==true))throw new Error('Native configured agent unavailable');
        await runtime.recordActivation('installed',result.employeeId);configuration={state:'installed',employeeId:result.employeeId};return result;
      }catch(error){if(error instanceof CustomerHostStartupRecoveryError)throw error;if(configuration?.state==='bootstrapping'){await runtime.recordActivation('error').catch(()=>{});configuration={state:'error'};}throw new Error('Mini computer setup could not finish; open it and retry');}finally{activationPhase=undefined;}
    }),
    // Main-only reservation. It cannot prepare an unfinished setup or password change.
    inspectCurrentCustomerUpdate:() => exclusive(async () => {
      if (!await runtime.signInConfigured()) throw new Error('Finish the original sign-in transaction before updating');
      const checkpoint = await runtime.activationCheckpoint();
      if (!checkpoint || !['installed', 'ready'].includes(checkpoint.state) || !checkpoint.employeeId)
        throw new Error('Existing configured native guest required before updating');
      await runtime.assertEnrolledVm((await custody.ownerRecord()).vmId);
      return custody.readUpdatePreservation();
    }),
    prepareCurrentCustomerUpdate:(readGuest:() => Promise<string>, detach:() => Promise<void>) => exclusive(async () => {
      if (!await runtime.signInConfigured()) throw new Error('Finish the original sign-in transaction before updating');
      const checkpoint = await runtime.activationCheckpoint();
      if (!checkpoint || !['installed', 'ready'].includes(checkpoint.state) || !checkpoint.employeeId)
        throw new Error('Existing configured native guest required before updating');
      const before = await custody.readUpdatePreservation(), guestSha256 = await readGuest();
      if (!/^[a-f0-9]{64}$/.test(guestSha256)) throw new Error('Actual original guest evidence required');
      await detach();
      const after = await custody.readUpdatePreservation();
      if (JSON.stringify(after) !== JSON.stringify(before) || await readGuest() !== guestSha256)
        throw new Error('Original native guest changed during update detach');
      return Object.freeze({...after, guestSha256});
    }),
    readResources:() => exclusive(async () => custody.readResources()),
    saveResources:(value:unknown) => exclusive(async () => custody.saveResources(value)),
    stopForResources:(disconnect?:() => Promise<unknown>) => exclusive(async signal => {
      await custody.stop(disconnect); const deadline=Date.now()+75000;
      for(;;){if(signal.aborted)throw new Error('Original VM stop cancelled');
        const state=await custody.readResources();if(state.stopped)return state;
        if(Date.now()>=deadline)throw new Error('Original graceful VM stop remains unconfirmed');
        await new Promise(resolve=>setTimeout(resolve,1000));}
    }),
    openVm:() => exclusive(async signal => {
      if(!await custody.hasPreparedInstallation()){reportActivation('Preparing Windows…');await runtime.resumeUnattendedPreparation(signal);}
      reportActivation('Starting your mini computer…');await custody.open(deps.backgroundVm?'headless':'separate',signal);
      reportActivation('waiting for Windows guest enrollment');await runtime.waitForEnrollment(signal);
      await diskGrowth?.complete((expand,expected)=>runtime.diskGeometry(expand,signal,expected));
      if(await configured())reportActivation('Connecting your mini computer…');
    }),
    developmentInstallerConsole:async()=>{await live();if(!custody.developmentInstallerConsole)throw Error('Original source installer console unavailable');return custody.developmentInstallerConsole();},
    retireDevelopmentSoftware:(apply=false) => exclusive(signal => runtime.retireDevelopmentSoftware(signal,apply)),
    stopVm:() => exclusive(async () => custody.stop()),
    cancelAndStop,
    cancel:() => { operation?.abort(); },
    cancelAndWait:async()=>{const closed=operationClosed;operation?.abort();await closed;},
  };
}
