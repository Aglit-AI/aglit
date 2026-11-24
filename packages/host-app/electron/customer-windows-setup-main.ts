import {createCustomerWindowsOAuthAccounts} from './customer-windows-oauth-accounts';
import {customerOAuthProviders,customerOAuthUnsupportedProviders,parseCustomerOAuthAccountRequest,parseCustomerOAuthCodeRequest} from '../../host-setup-shared/src/contracts/customer-oauth-account';
import type {CustomerLocalDetection,CustomerLocalProvider} from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import type {WindowsSourceDependencies} from './customer-windows-development-contract';
import {customerWindowsStoreMode} from './customer-host-package';
import type { CustomerModelAccountView } from '../../host-setup-shared/src/contracts/customer-oauth-account';
import {createCustomerWindowsQualificationMedia} from './customer-windows-qualification-media';
import {CUSTOMER_DOWNLOAD_DRAIN_PENDING_SCHEMA} from './customer-download-guest-observation';
import type {CustomerDownloadQualification} from './customer-download-observer';
import { admitComputerSetupResources, readComputerSetupResources, readHostFreeGB } from './customer-computer-resources';
import {customerMiniComputerLauncher} from './customer-mini-computer-menu';
import {customerMiniComputerDeleted,customerMiniComputerRoot,customerSelectedMiniComputer} from './customer-mini-computers';
import {parseCustomerHostComputersRequest} from '../../host-setup-shared/src/contracts/customer-host-computers';
import {CUSTOMER_HOST_CONSOLE_ORIGIN,CUSTOMER_HOST_CONSOLE_SETUP} from '../../host-setup-shared/src/contracts/customer-host-console';
import type {CustomerWindowsDevelopmentApplication} from './customer-windows-guest-runtime';
import { customerProfilePlatformAdapter } from './customer-profile-platform-adapter';
import type {CustomerHostVmCloseIntent} from '../../host-setup-shared/src/contracts/customer-host-vm-lifecycle';
import { bootstrapCustomerHostComputer, canOpenCustomerHostProduct } from '../../host-setup-shared/src/contracts/customer-host-platform-adapter';
import type {CustomerPublicReleaseCheck} from '../../host-setup-shared/src/contracts/customer-public-release-check';
import { parseComputerSetupInput, computerSetupTermUrl, computerSetupTerms } from '../../host-setup-shared/src/contracts/customer-computer-setup';
import { createCustomerWindowsRecordStorage } from './customer-windows-record-storage';
import { recordComputerSetupTerms } from './customer-computer-setup-terms';
import fs from 'node:fs';
import path from 'node:path';
import { customerVmResourceLimits, parseCustomerVmResources } from '../../host-setup-shared/src/contracts/customer-vm-resources';
import {randomUUID} from 'node:crypto';
import {parseCustomerVmDiskResize,parseCustomerVmDiskResizeResourceWrite} from '../../host-setup-shared/src/contracts/customer-host-vm-control';
import os from 'node:os';
import type { CustomerHostProductConnection } from './customer-host-sdk';
import { isCustomerHostSetupEntry, isCustomerHostSetupRequestEntry, isCustomerHostVmSettingsEntry, isCustomerHostLocalVmSettingsEntry } from '../../host-setup-shared/src/contracts/customer-host-console';
import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell, type IpcMainInvokeEvent } from 'electron';
import { customerWindowsSetupSaveFailure, customerWindowsSetupSaveFailureMessage, type CustomerWindowsSetupSaveStage } from '../../host-setup-shared/src/contracts/customer-windows-setup-save-failure';
import { createCustomerWindowsSetup } from './customer-windows-setup';
import {openCustomerWindowsIsoDownload} from './customer-windows-iso-download';
import { createCustomerWindowsSetupStorage } from './customer-windows-setup-storage';
import { isCustomerHostRuntime } from './customer-host-runtime';
import { parseCustomerLocalDraft } from './customer-local-setup-storage';
import { createCustomerWindowsAccounts } from './customer-windows-accounts';
import { customerLocalProviderConnectionSchema, parseCustomerNativeValidation, type CustomerLocalNativeValidation } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import {parseCustomerWindowsConfiguredAgent} from '../../host-setup-shared/src/contracts/customer-windows-configured-agent';
const acceptanceContract=require('../../host-setup-shared/src/contracts/customer-download-native-acceptance.cjs');

const actions = ['open-setup-terms', 'read-vm-control', 'start-vm', 'restart-vm', 'resize-vm-disk', 'read-resources', 'save-resources', 'stop-for-resources', 'state', 'save', 'detect-accounts', 'connect-provider', 'oauth-provider', 'complete-oauth-code', 'prepare-windows', 'install-vm-engine',
  'open-windows-download', 'create-vm', 'open-vm-setup', 'enroll-windows-vm', 'activate-vm', 'stop-vm', 'open-devices', 'check-native-setup'] as const;

/** OS-owned Windows setup, exposed only to the app's fixed first-party main frame. */
export function mountCustomerWindowsFirstPartySetup(deps: {
  profile?: string;
  registerIpc?: boolean;
  qualification?():Promise<CustomerDownloadQualification|null>;
  backgroundVm?: true;
  developmentArgs?:readonly string[];
  developmentRenewalCheck?:boolean;
  developmentImportConsent?:(providers:readonly string[],vmId:string)=>Promise<void>;
  developmentWindowsIso?: string;
  developmentApplication?:CustomerWindowsDevelopmentApplication;
  developmentSource?:WindowsSourceDependencies;
  window(): BrowserWindow | null;
  origin: string;
  active?:()=>boolean;
  onGuestReady?:(connection:CustomerHostProductConnection,reconnecting?:true)=>Promise<CustomerHostProductConnection|void>;
  onGuestDisconnected?:()=>Promise<void>;
}) {
  if ((deps.backgroundVm || deps.developmentWindowsIso || deps.developmentApplication || deps.developmentSource || deps.developmentImportConsent || deps.developmentRenewalCheck) && app.isPackaged) throw Error('Background development mode requires an unpackaged Host');
  const profile=deps.profile??app.getPath('userData');
  const entry = new URL('/setup/local-employee', deps.origin).href;
  let closed = false,closingRequests=false;
  const pendingRequests=new Set<Promise<unknown>>();
  let qualificationOperation:CustomerDownloadQualification|undefined;
  const qualificationConsent=async()=>{
    if(!qualificationOperation)return false;
    if(await deps.qualification?.()!==qualificationOperation)throw Error('Original native qualification changed');
    await qualificationOperation.assert();return true;
  };
  const installationMedia=createCustomerWindowsQualificationMedia(async()=>await deps.qualification?.()??null);
  let detectedAccounts: CustomerLocalDetection[] = [];
  let modelAccounts: CustomerModelAccountView[] = [];
  let nativeValidation: CustomerLocalNativeValidation | undefined;
  let validationVmId: string | undefined;
  let validationEpoch = 0;
  let signIn:AbortController|undefined,activation:AbortController|undefined;
  let signInClosed:Promise<void>|undefined,activationClosed:Promise<void>|undefined;
  const assertRuntime = () => {
    if (closed || process.platform !== 'win32' || !isCustomerHostRuntime()) throw new Error('Installed Windows customer setup required');
  };
  const assertWindow = (allowQualification=true) => {
    assertRuntime();if(closingRequests)throw Error('Original Host connection is closing');
    if(deps.active?.()===false)throw Error('Standby cannot change original native setup');
    const window = deps.window();
    if (!window || window.isDestroyed() || window.webContents.isDestroyed() || !(allowQualification&&qualificationOperation||isCustomerHostSetupEntry(window.webContents.getURL(), entry) || isCustomerHostVmSettingsEntry(window.webContents.getURL()) || isCustomerHostLocalVmSettingsEntry(window.webContents.getURL(),entry)))
      throw new Error('Open local setup to continue');
    return window;
  };
  let publishedUi:CustomerHostProductConnection|undefined,uiEpoch=0,renewalCheckPending=deps.developmentRenewalCheck===true;
  let uiRenewal:ReturnType<typeof setTimeout>|undefined,uiRenewing=false;
  const clearUiRenewal=()=>{if(uiRenewal)clearTimeout(uiRenewal);uiRenewal=undefined;};
  const publishGuest=async(connection:CustomerHostProductConnection,reconnecting?:true)=>{
    assertRuntime();const epoch=++uiEpoch;clearUiRenewal();
    const previous=publishedUi;
    const actual=await deps.onGuestReady?.(connection,reconnecting)??connection;
    if(closed||epoch!==uiEpoch){await actual.detach?.();return;}
    publishedUi=actual;
    const renew=async()=>{
      if(closed||epoch!==uiEpoch||publishedUi!==actual||uiRenewing)return;
      uiRenewing=true;
      try{
        // Reauthorize the same running native VM before its bounded relay expires.
        // This does not start a stopped VM, install software, or copy accounts.
        if((await setup.vmControls.state()).state!=='running')return;
        const previousLive=actual.isLive?.()===true;
        if(!actual.renew)throw Error('Original native viewer renewal unavailable');
        await actual.renew();
        if(closed||epoch!==uiEpoch||publishedUi!==actual)return;
        if(actual.isLive?.()!==true)throw Error('Original native viewer renewal failed');
        // Preserve the original object, URL and capability. Active SDK/voice and
        // video streams retain their admitted transport across reauthorization.
        uiRenewal=setTimeout(()=>void renew(),12*60*1000);uiRenewal.unref();
        if(deps.developmentRenewalCheck&&!app.isPackaged)fs.writeFileSync(path.join(profile,'development-viewer-renewal-'+Date.now()+'.json'),JSON.stringify({kind:'aglit-development-viewer-renewal-v1',previousLive,newLive:true,sameIdentity:true,transportPreserved:true}),{flag:'wx',mode:0o600});
      }catch{
        if(!closed&&epoch===uiEpoch&&actual.isLive?.()){
          uiRenewal=setTimeout(()=>void renew(),30000);uiRenewal.unref();
        }
      }finally{uiRenewing=false;}
    };
    const renewalDelay=renewalCheckPending?30000:12*60*1000;renewalCheckPending=false;
    uiRenewal=setTimeout(()=>void renew(),renewalDelay);uiRenewal.unref();
    if(previous&&previous!==actual)await previous.detach?.().catch(()=>{});
  };
  const disconnectGuest=async()=>{
    ++uiEpoch;clearUiRenewal();const previous=publishedUi;publishedUi=undefined;
    await deps.onGuestDisconnected?.();await previous?.detach?.().catch(()=>{});
  };
  const localStorage = createCustomerWindowsRecordStorage({ profile: profile, assertRuntime, encryption: safeStorage });
  const choices = createCustomerWindowsSetupStorage({ profile: profile, assertRuntime, protectedStorage: localStorage });
  let setup: ReturnType<typeof createCustomerWindowsSetup>;
  let creatingWithConsent: { vmId?: string } | undefined;
  const accounts = createCustomerWindowsAccounts({ profile: profile, home: app.getPath('home'),
    assertRuntime, protectedStorage: localStorage,
    assertEnrolledVm: vmId => setup.assertEnrolledVm(vmId),
    assertImportConsent: async (providers, vmId) => {
      if(await qualificationConsent()){assertWindow();return;}
      assertWindow();
      if(deps.developmentImportConsent){
        if(!deps.backgroundVm || process.env.NODE_ENV!=='development')throw Error('Scoped development consent required');
        await deps.developmentImportConsent(providers,vmId);assertWindow();return;
      }
      if(continuation){
        const draft=await choices.readReady();
        if(providers.some(provider=>!draft.providers.includes(provider)))throw Error('Explicit provider setup selection required');
        assertWindow();return;
      }
      const result = await dialog.showMessageBox(assertWindow(), { type: 'question', title: 'Use your AI accounts?',
        message: 'Copy your selected AI accounts to this mini computer?',
        detail: `Copy ${providers.join(', ')} to ${vmId} over its verified private guest connection. Aglit reads only the standard login files for this Windows user, stores a local copy in this mini computer's private Windows profile, and preserves the original logins. Credentials never appear here.`,
        buttons: ['Cancel', 'Copy accounts'], defaultId: 0, cancelId: 0, noLink: true });
      assertWindow(); if (result.response !== 1) throw new Error('Account copy cancelled');
    },
  });
  const oauthAccounts=createCustomerWindowsOAuthAccounts({profile,resources:process.resourcesPath,storage:localStorage,assertRuntime,oauthWindow:()=>assertWindow(),
    openOAuthUrl:async url=>{assertWindow();await shell.openExternal(url);}});
  const recordModelAccount=(view:CustomerModelAccountView)=>{
    modelAccounts=[...modelAccounts.filter(account=>account.provider!==view.provider),view];
    detectedAccounts=[...detectedAccounts.filter(account=>account.provider!==view.provider),{provider:view.provider,
      status:view.status==='connected'&&view.models.length?'available':view.status==='sign-in-required'?'missing':'unavailable',source:'protected-local-login'}];
  };
  const providerModels=async(provider:CustomerLocalProvider,signal:AbortSignal,vmId?:string):Promise<CustomerModelAccountView>=>{
    if(provider==='codex')return accounts.codexModels(signal,vmId);
    if(customerOAuthUnsupportedProviders.some(value=>value===provider))throw Error('OAuth provider unavailable');
    return oauthAccounts.account(provider,'refresh',signal,async()=>{assertWindow();});
  };
  const assertSupportedChoices=(draft:{providers:readonly CustomerLocalProvider[];primaryProvider:CustomerLocalProvider|null})=>{
    if(!draft.primaryProvider||draft.providers.some(provider=>customerOAuthUnsupportedProviders.some(value=>value===provider)))throw Error('Choose an available provider');
    if(draft.primaryProvider!=='codex'&&!draft.providers.includes('codex'))throw Error('Connect OpenAI for browser access before finishing setup');
  };
  setup = createCustomerWindowsSetup({
    developmentApplication:deps.developmentApplication,developmentSource:deps.developmentSource,
    ...(deps.backgroundVm ? { backgroundVm: true as const } : {}),
    profile: profile, assertRuntime, protectedStorage: localStorage, accounts,
    assertControlActive: () => { assertRuntime(); if (deps.active?.() === false) throw Error('Original Host VM control is inactive'); },
    connectGuest: async connection => { assertRuntime(); await publishGuest(await connection.openProductUi(),true); },
    disconnectGuest: async () => { assertRuntime(); await disconnectGuest(); },
    prepareGuest: async (connection, signal) => {
      const draft = await choices.readReady();
      assertWindow();
      parseCustomerLocalDraft(draft);
      assertSupportedChoices(draft);
      if (!draft?.primaryProvider || !draft.model) throw new Error('Connect Codex and choose a model before finishing setup');
      const vmId = connection.enrollment.guestHardwareId;
      await setup.assertEnrolledVm(vmId);
      const references:Awaited<ReturnType<typeof accounts.importSelected>>=[];
      for(const provider of draft.providers){
        if(provider==='codex'){references.push(...await accounts.importSelected(['codex'],vmId,signal));continue;}
        const existing=await accounts.existingReference(vmId,provider);
        if(existing){references.push(existing);continue;}
        const view=await providerModels(provider,signal);
        if(view.status!=='connected'||!view.accountId||!view.models.length||(draft.primaryProvider===provider&&!view.models.some(model=>model.id===draft.model)))throw Error('Choose an available model from your connected account');
        const credential=await oauthAccounts.credential(provider,view.accountId);
        try{references.push(await accounts.importOAuth(provider,view.accountId,vmId,credential,signal));}finally{credential.fill(0);}
      }
      const codexReady=await setup.hasCodexLogin(signal);
      await connection.copyProviderAccounts(references.filter(reference=>reference.provider!=='codex'||!codexReady),reference=>accounts.credential(reference),signal);
      {
        const selected = references.find(reference => reference.provider === draft.primaryProvider);
        if (!selected) throw new Error('Selected AI account unavailable');
        const browserAccount = references.find(reference => reference.provider === 'codex');
        await connection.configureModelWorker({ provider: draft.primaryProvider, accountId: selected.accountId, model: draft.model,
          ...(browserAccount ? { browserAccountId: browserAccount.accountId } : {}) }, signal);
      }
    },
    configureGuest: async (connection, signal) => {
      const draft = await choices.readReady();
      assertWindow();
      parseCustomerLocalDraft(draft);
      assertSupportedChoices(draft);
      if (!draft?.primaryProvider || !draft.model) throw new Error('Connect Codex and choose a model before finishing setup');
      const vmId = connection.enrollment.guestHardwareId;
      await setup.assertEnrolledVm(vmId);
      if (signal.aborted) throw new Error('Setup cancelled');
      const grant = await connection.invokeLocalSdk('/customer-guest/configuration', { action: 'authorize' }, signal);
      if (Object.keys(grant).sort().join(',') !== 'grantId,local_installation_id' ||
          typeof grant.grantId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(grant.grantId))
        throw new Error('Native guest configuration grant unavailable');
      const result = await connection.invokeLocalSdk('/customer-guest/configuration', { action: 'configure',
        grantId: grant.grantId, employeeName: draft.employeeName, systemPrompt: draft.systemPrompt,
        provider: draft.primaryProvider, model: draft.model }, signal);
      const configured = parseCustomerWindowsConfiguredAgent(result, connection.enrollment.installationId);
      await setup.assertEnrolledVm(vmId); assertWindow();
      return configured;
    },
    assertConsent: async (action, vmId) => {
      if(await qualificationConsent()){assertWindow();if(action!=='install-windows-in-mini-computer'||await installationMedia.licenseConfirmed())return;}
      if (action === 'open-mini-computer' || action === 'stop-mini-computer') { assertWindow(); return; }
      // The validated first-party Continue action already authorizes bootstrap.
      // Its transaction still verifies native enrollment before guest effects.
      if(action==='bootstrap-mini-computer'&&continuation){assertWindow();return;}
      // The first-party setup click and current license acceptance authorize
      // this new VM's creation and Windows installation as one operation.
      if (creatingWithConsent && action === 'create-mini-computer' && !creatingWithConsent.vmId && vmId) {
        assertWindow(); creatingWithConsent.vmId = vmId; return;
      }
      if (action === 'create-mini-computer') throw Error('Use Set up mini computer after accepting the license terms');
      if (creatingWithConsent && action === 'install-windows-in-mini-computer' && creatingWithConsent.vmId) {
        assertWindow(); return;
      }
      const descriptions = {
        'prepare-windows': ['Prepare Windows?', setup.vmEngine==='openvmm'?'Open Windows settings, choose More Windows features, and enable Windows Hypervisor Platform. Windows may ask for administrator approval and a restart.':'Restore the Windows features required by this existing mini computer on its original host. Windows may ask for administrator approval and a restart.'],
        'open-mini-computer': ['Open your mini computer?', 'Open the window for your own mini computer.'],
        'stop-mini-computer': ['Shut down your mini computer?', 'Ask this mini computer to shut down normally. Save work inside it first.'],
        'install-windows-in-mini-computer': ['Install Windows inside your mini computer?', 'Windows will be installed only on the new virtual disk. Review the Microsoft Windows license terms for your selected installation image and confirm that you have the required license before continuing. Aglit creates a private account and signs it in once to complete setup, then removes automatic login and its temporary answer media. Your physical Windows installation stays unchanged.'],
        'bootstrap-mini-computer': ['Set up apps inside your mini computer?', 'Install Aglit and its browser inside this mini computer. New mini computers open automatically, so anyone with access to their window can use them. Aglit manages their sign-in; you do not need to enter a password. Existing mini computer password settings and your physical computer’s sign-in stay unchanged. Windows and app permission prompts still appear when needed.'],
        'change-mini-computer-description': ['Update your mini computer?', 'Update its name or instructions after it has shut down. Its existing AI providers and model stay selected. Open it and finish setup again to apply the description.'],
      } as const;
      const [message, detail] = descriptions[action];
      const result = await dialog.showMessageBox(assertWindow(), { type: 'question', title: 'Set up mini computer',
        message, detail: detail + (vmId ? '\nMini computer: ' + vmId : ''),
        buttons: ['Cancel', 'Continue'], defaultId: 0, cancelId: 0, noLink: true });
      assertWindow();
      if (result.response !== 1) throw new Error('Setup cancelled');
    },
    installationMedia,
    downloadWindowsIso:signal=>openCustomerWindowsIsoDownload({window:assertWindow,signal}),
    selectWindowsIso: async () => {
      if (deps.developmentWindowsIso) { assertWindow(); return deps.developmentWindowsIso; }
      const result = await dialog.showOpenDialog(assertWindow(), { title: 'Choose the Windows download for your mini computer',
        properties: ['openFile'], filters: [{ name: 'Windows installation image', extensions: ['iso'] }] });
      assertWindow();
      return result.canceled ? null : result.filePaths.length === 1 ? result.filePaths[0] : null;
    },
    openExternal: async url => { assertWindow(); await shell.openExternal(url); },
  });
  const readValidation = async (action: 'start' | 'status', vmId: string) => {
    const window = assertWindow();
    const epoch = validationEpoch;
    const abort = () => setup.cancel();
    window.webContents.once('destroyed', abort);
    try {
      const response = await setup.readNativeReadiness(action);
      assertWindow();
      const current = await setup.getState();
      if (epoch !== validationEpoch || current.vm.state !== 'enrolled' || current.vm.vmId !== vmId) throw new Error('Original mini computer changed');
      nativeValidation = parseCustomerNativeValidation(response, response.local_installation_id);
      validationVmId = vmId;
    } finally { window.webContents.removeListener('destroyed', abort); }
  };
  let continuation: AbortController | undefined;
  let creationController: AbortController | undefined;
  let creationInput: unknown;
  let creationResult: unknown;
  let stateReading:Promise<unknown>|undefined;
  let visibleState:Record<string,unknown>&{vm:Awaited<ReturnType<typeof setup.getState>>['vm']}|undefined;
  const invokeNative = async (fields: { action: string; input?: unknown }) => {
    const window = assertWindow();
    if (customerMiniComputerDeleted(profile) && fields.action !== 'state' && fields.action !== 'state-native')
      throw Error('Deleted employee cannot be set up again');
    if (fields.action === 'save') parseCustomerLocalDraft(fields.input);
    if(fields.action==='oauth-provider')parseCustomerOAuthAccountRequest(fields.input);
    if(fields.action==='complete-oauth-code'){const input=parseCustomerOAuthCodeRequest(fields.input);await oauthAccounts.complete(input);assertWindow();return{success:true};}
    if (fields.action === 'create-vm') parseComputerSetupInput(fields.input, 'windows');
    if (fields.action === 'open-setup-terms') { const url = computerSetupTermUrl(fields.input, 'windows'); assertWindow(); await shell.openExternal(url); return { opened: true }; }
    const resize=fields.action==='resize-vm-disk'?parseCustomerVmDiskResize(fields.input):fields.action==='save-resources'&&fields.input&&typeof fields.input==='object'&&(fields.input as Record<string,unknown>).operation==='resize_disk'?parseCustomerVmDiskResizeResourceWrite(fields.input):undefined;
    if (fields.action === 'save-resources'&&!resize) parseCustomerVmResources(fields.input, customerVmResourceLimits(os.cpus().length, os.totalmem()));
    if (fields.action === 'read-resources') { const state = await setup.readResources(); assertWindow(); return state; }
    if (fields.action === 'read-vm-control') { const state = await setup.vmControls.state(); assertWindow(); return state; }
    if(resize){await setup.vmControls.resizeDisk!(resize.disk_gb,randomUUID());assertWindow();return setup.vmControls.state();}
    if (fields.action === 'start-vm' || fields.action === 'restart-vm') {
      validationEpoch++; nativeValidation = undefined; validationVmId = undefined;
      await setup.vmControls.execute(fields.action === 'start-vm' ? 'start' : 'restart');
      assertWindow(); return setup.vmControls.state();
    }
    if (fields.action === 'save-resources') { const state = await setup.saveResources(fields.input); assertWindow(); return state; }
    if (fields.action === 'stop-for-resources') { const state = await setup.stopForResources(deps.onGuestDisconnected); assertWindow(); return state; }
    if (fields.action === 'state' || fields.action === 'state-native') {
      // Progress is a read-only snapshot while this Host owns an action. Do not
      // compete with its native transaction by reopening all native state on each poll.
      // Every mutating action still independently proves its live native owner.
      if(fields.action==='state'&&creationController&&visibleState){
        // Creation is active, but the cached power/runtime observation predates
        // this operation. Omit it until the next fresh native state read.
        const {guestPower:_cachedPower,runtime:_cachedRuntime,...vm}=visibleState.vm;
        const progress=setup.progress();
        return {...visibleState,vm:{...vm,...progress,state:'creating' as const,creationRetryAvailable:false,phase:progress.phase??'Preparing Windows…',nativeValidation:undefined}};
      }
      if(fields.action==='state'&&continuation&&visibleState)return {...visibleState,vm:{...visibleState.vm,...setup.progress(),nativeValidation:undefined}};
      if(fields.action==='state'&&stateReading)return stateReading;
      const reading=(async()=>{
      let state = await setup.getState();
      const saved = await choices.readStatus();
      const draft = saved?.draft ?? null;
      const epoch = validationEpoch;
      if (validationVmId && state.vm.vmId !== validationVmId) { nativeValidation = undefined; validationVmId = undefined; }
      // Browser proof starts from an active conversation in the product UI.
      // Poll only an explicitly started challenge; an installed checkpoint is
      // not proof and must not trigger repeated guest SDK sessions before UI opens.
      if (state.vm.state === 'enrolled' && state.vm.vmId && validationVmId === state.vm.vmId) {
        try { await readValidation('status', state.vm.vmId); }
        catch { if(epoch===validationEpoch){nativeValidation = { state: 'revoked', reason: 'owner-or-invocation-changed' }; validationVmId = state.vm.vmId;} }
        state = await setup.getState();
      }
      assertWindow();
      assertWindow();
      const visibleValidation = epoch === validationEpoch && validationVmId === state.vm.vmId ? nativeValidation : undefined;
      visibleState = { ...state, localSetupAvailable: true, resourceOffer: await readComputerSetupResources(profile), hostFreeGB: await readHostFreeGB(profile), requiresConfigurationSave: saved?.requiresSave ?? false, detectedAccounts, modelAccounts, draft,
        vm: { ...state.vm, ...(visibleValidation ? { nativeValidation: visibleValidation } : {}) } };
      return visibleState;
      })();
      if(fields.action==='state'){stateReading=reading.finally(()=>{stateReading=undefined;});return stateReading;}
      return reading;
    }
    if (fields.action === 'save') {
      const next = parseCustomerLocalDraft(fields.input);
      assertSupportedChoices(next);
      let stage: CustomerWindowsSetupSaveStage = 'state';
      try {
        await setup.getState();
        const saved=await choices.readStatus();
        if(saved&&!saved.requiresSave&&saved.draft.primaryProvider===next.primaryProvider&&saved.draft.model===next.model&&JSON.stringify([...saved.draft.providers].sort())===JSON.stringify([...next.providers].sort()))
          return setup.saveChoices(next,saved.draft,async()=>{assertWindow();return choices.save(next);},false);
        stage = 'models';
        // This bound includes the production package/profile and credential
        // proofs, which launch several bounded native checks. The model HTTP
        // request keeps its own 15-second limit; do not spend that preparation
        // time from a 20-second account deadline or skip any ownership check.
        // The setup picker observes the Host account before opening the VM.
        // prepareGuest separately rechecks the preserved guest account's catalog.
        const view = await providerModels(next.primaryProvider!,AbortSignal.timeout(120000));
        stage = 'owner'; assertWindow();
        stage = 'selection';
        if (!view.models.some(model => model.id === next.model)) throw new Error('Choose an available model from your connected account');
        recordModelAccount(view);
        stage = 'preferences'; const current = await choices.readStatus();
        stage = 'apply';
        return await setup.saveChoices(next, current?.draft ?? null, async () => {
          stage = 'persist'; assertWindow(); const result = await choices.save(next); stage = 'apply'; return result;
        }, current?.requiresSave ?? false);
      } catch (error) {
        const failure = customerWindowsSetupSaveFailure(stage, error);
        console.error(JSON.stringify(failure));
        throw new Error(customerWindowsSetupSaveFailureMessage(failure));
      }
    }
    if (fields.action === 'check-native-setup') {
      const current = await setup.getState();
      assertWindow();
      if (current.vm.state !== 'enrolled' || !current.vm.vmId) throw new Error('Start your AI inside the connected mini computer first');
      await readValidation('start', current.vm.vmId);
      // An active product conversation owns its native browser challenge.
      // Do not reload that product page and discard the conversation here.
      if (!continuation && assertWindow().webContents.getURL() === entry) await platformSetup.finish(new AbortController().signal);
      return { success: true };
    }
    if(fields.action==='oauth-provider'){
      const input=parseCustomerOAuthAccountRequest(fields.input);
      if(creationController||continuation)throw Error('Wait for the current setup action');
      const controller=new AbortController();continuation=controller;const abort=()=>controller.abort();window.webContents.once('destroyed',abort);
      try{
        const current=await setup.getState();
        if(current.vm.state==='enrolled'&&!current.providerChoicesEditable)throw Error('Keep your mini computer’s existing AI choices');
        if(current.vm.vmId&&await accounts.hasProviderSelection(current.vm.vmId,input.provider))throw Error('The mini computer keeps its existing provider login');
        recordModelAccount({provider:input.provider,status:'unavailable',models:[]});
        const view=await oauthAccounts.account(input.provider,input.mode,controller.signal,async()=>{assertWindow();});
        assertWindow();recordModelAccount(view);return view;
      }finally{window.webContents.removeListener('destroyed',abort);if(continuation===controller)continuation=undefined;}
    }
    if(fields.action==='connect-provider'){
      const input=fields.input as Record<string,unknown>;
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).sort().join(',')!==customerLocalProviderConnectionSchema.required.join(',')||input.provider!=='codex'||input.source!=='new-login')throw Error('Invalid Codex sign-in request');
      if(creationController||continuation)throw Error('Wait for mini computer setup before signing in');
      const controller=new AbortController();continuation=controller;
      const abort=()=>controller.abort();window.webContents.once('destroyed',abort);
      try{const current=await setup.getState();
        if(current.vm.state==='enrolled'){
          if(!current.providerChoicesEditable)throw Error('Keep your mini computer’s existing AI choices');
          if(current.vm.guestPower==='running'){
            if(await setup.hasCodexLogin(controller.signal))throw Error('Your mini computer keeps its existing Codex login');
          }else if(current.vm.guestPower!=='stopped')throw Error('Original mini computer power state unavailable');
        }
        await accounts.signIn(controller.signal);assertWindow();detectedAccounts=[...detectedAccounts.filter(account=>account.provider!=='codex'),...await setup.detectAccounts()];recordModelAccount(await accounts.codexModels(controller.signal));return{success:true};}
      finally{window.webContents.removeListener('destroyed',abort);if(continuation===controller)continuation=undefined;}
    }
    if (fields.action === 'detect-accounts') {
      detectedAccounts = await setup.detectAccounts(); modelAccounts = [];
      if (detectedAccounts.some(account => account.provider === 'codex' && account.status === 'available')) {
        try { modelAccounts = [await accounts.codexModels(AbortSignal.timeout(20000))]; }
        catch { modelAccounts = [{ provider: 'codex', status: 'unavailable', models: [] }]; }
      }
      const current=await setup.getState();
      for(const account of await oauthAccounts.list()){if(account.provider==='codex'||account.provider==='gemini'||current.vm.vmId&&await accounts.hasProviderSelection(current.vm.vmId,account.provider))continue;try{recordModelAccount(await providerModels(account.provider,AbortSignal.timeout(120000)));}catch{recordModelAccount({provider:account.provider,status:'unavailable',models:[]});}}
      assertWindow(); return { success: true };
    }
    if (fields.action === 'open-devices') {
      const window=assertWindow();
      // Setup's automatic open and the user's Open mini computer action share
      // this Host window. The ordinary web Console has no local VM connection.
      if(publishedUi?.isLive?.()&&window.webContents.getURL()!==CUSTOMER_HOST_CONSOLE_SETUP)
        await window.loadURL(CUSTOMER_HOST_CONSOLE_SETUP);
      if(assertWindow()!==window)throw Error('Original Host window changed');
      window.show();window.focus();return {success:true};
    }
    if (fields.action === 'prepare-windows') return setup.prepareWindows();
    if (fields.action === 'install-vm-engine') return setup.installEngine();
    if (fields.action === 'open-windows-download') return setup.openWindowsDownload();
    if (fields.action === 'create-vm') {
      if (creationInput !== undefined) throw Error('Mini computer creation is already active');
      const controller = new AbortController(); creationController = controller; creationInput = fields.input;
      const abort = () => controller.abort(); window.webContents.once('destroyed', abort);
      try {
        const input=parseComputerSetupInput(fields.input,'windows'),state=await setup.getState();
        controller.signal.throwIfAborted();
        // Recovery keeps the stopped VM's existing disk and resource allocation.
        if(!(state.vm.state==='setup'&&state.vm.creationRetryAvailable))await admitComputerSetupResources(profile,input.resources);
        controller.signal.throwIfAborted();
        await platformSetup.adapter.createComputer(controller.signal); return creationResult;
      }
      finally { window.webContents.removeListener('destroyed', abort); creationController = undefined; creationInput = undefined; creationResult = undefined; }
    }
    if (fields.action === 'create-vm-native') {
      const accepted = recordComputerSetupTerms(profile, fields.input, 'windows', assertRuntime);
      if (creatingWithConsent) throw Error('Mini computer setup is already active');
      validationEpoch++; nativeValidation = undefined; validationVmId = undefined;
      creatingWithConsent = {};
      try { return await setup.createVm(accepted.media,accepted.resources); }
      finally { creatingWithConsent = undefined; }
    }
    if (fields.action === 'open-vm-setup') return setup.openVm();
    if (fields.action === 'enroll-windows-vm') { validationEpoch++; nativeValidation = undefined; validationVmId = undefined; return setup.enrollVm(); }
    if (fields.action === 'activate-vm') {
      if (continuation) throw Error('Mini computer setup is already active');
      const controller = new AbortController(); continuation = controller;
      const abort = () => controller.abort(); window.webContents.once('destroyed', abort);
      try { await choices.readReady();await setup.openVm();return await platformSetup.finish(controller.signal); }
      catch(error){
        if(deps.developmentApplication&&!app.isPackaged){try{assertRuntime();const detail=error instanceof Error&&/^(Native UI stream failed|Guest UI initialization failed) [A-Za-z]+Exception:[0-9]+:guard-?[0-9]+(?::resource[0-9]+)?$/.test(error.message)?error.message:'native-activation-unavailable';fs.writeFileSync(path.join(profile,'development-activation-failure-'+Date.now()+'.json'),JSON.stringify({kind:'aglit-development-activation-failure-v1',detail}),{flag:'wx',mode:0o600});}catch{}}
        throw error;
      }
      finally { window.webContents.removeListener('destroyed', abort); if (continuation === controller) continuation = undefined; }
    }
    if (fields.action === 'activate-native') {
      await choices.readReady();
      validationEpoch++; nativeValidation = undefined; validationVmId = undefined;
      const result = await setup.activateVm(); assertWindow(); return result;
    }
    if (fields.action === 'stop-vm') {
      creationController?.abort(); continuation?.abort();
      validationEpoch++; nativeValidation = undefined; validationVmId = undefined;
      return setup.cancelAndStop();
    }
    throw new Error('Windows setup step unavailable');
  };
  const platformSetup = customerProfilePlatformAdapter({
    profile: profile, platform: 'windows', assertOwner: () => { assertWindow(); }, controls: setup.vmControls,
    // Native setup decisions always obtain fresh state; renderer progress may use a snapshot.
    invoke: (action, input) => invokeNative({ action: action==='state'?'state-native':action, input }),
    canResumeCreation:()=>setup.canResumeCreation(),
    // This process owns a profile allocated by the native collection menu.
    create: async () => {
      if (creationInput === undefined) throw Error('Accept the installer terms in this computer before creating it');
      creationResult = await invokeNative({ action: 'create-vm-native', input: creationInput }); return creationResult;
    },
    hasCodexLogin: signal => setup.hasCodexLogin(signal),
    // Preserve the existing native account-import/bootstrap transaction. It
    // refuses a missing login instead of claiming that OAuth has completed.
    signInCodex: async () => { await setup.prepareCodexLogin(); },
    select: async () => { assertWindow(); await publishGuest(await (await setup.getConnection()).openProductUi()); },
    cancel: () => setup.cancelAndStop(),lifecycle:setup.lifecycle,getStartupCheckpoint:()=>setup.startupCheckpoint(),
  });
  const handleRequest = async (event:IpcMainInvokeEvent, request: unknown) => {
    const window = assertWindow(false);
    const action = request && typeof request === 'object' ? (request as Record<string, unknown>).action : undefined;
    if (event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame ||
        !isCustomerHostSetupRequestEntry(event.senderFrame.url, entry, action) || !request || typeof request !== 'object' || Array.isArray(request))
      throw new Error('Native setup requires its own main frame');
    if(action!=='state'&&(qualificationOperation||await deps.qualification?.()))throw Error('Original public qualification owns setup');
    return executeRequest(request);
  };
  const executeRequest=(request:unknown)=>{
    if(closingRequests)throw Error('Original Host connection is closing');
    const pending=(async()=>{
    if(qualificationOperation)await qualificationConsent();
    assertWindow();
    if(!request||typeof request!=='object'||Array.isArray(request))throw Error('Invalid Windows setup request');
    const fields = request as Record<string, unknown>;
    if (Object.keys(fields).some(key => !['action', 'input'].includes(key)) ||
        !actions.some(action => action === fields.action) || (!['save', 'save-resources', 'create-vm', 'open-setup-terms', 'connect-provider', 'oauth-provider', 'complete-oauth-code'].includes(fields.action as string) && fields.input !== undefined))
      throw new Error('Invalid Windows setup request');
    return invokeNative(fields as { action: string; input?: unknown });
    })();
    pendingRequests.add(pending);void pending.finally(()=>pendingRequests.delete(pending)).catch(()=>{});return pending;
  };
  if(deps.registerIpc!==false)ipcMain.handle('customer-first-party-setup',handleRequest);
  // Use the shared renderer contract and the same native collection/launcher as
  // the menu. Every profile keeps its own process, enrollment and guest login.
  const computerLauncher=app.isPackaged||deps.developmentArgs?customerMiniComputerLauncher({root:customerMiniComputerRoot(profile),assertOwner:assertRuntime,developmentArgs:deps.developmentArgs}):undefined;
  if(computerLauncher)ipcMain.handle('customer-host-computers-v1',async(event,input:unknown)=>{
    const window=deps.window();
    const allowed=()=>{try{return !!window&&!window.isDestroyed()&&event.sender===window.webContents&&event.senderFrame===window.webContents.mainFrame&&
      (event.senderFrame.url===entry||new URL(event.senderFrame.url).origin===CUSTOMER_HOST_CONSOLE_ORIGIN);}catch{return false;}};
    if(!allowed()||deps.active?.()===false)throw Error('Original Host window required');
    const request=parseCustomerHostComputersRequest(input);assertRuntime();
    if(request.action!=='list'&&(qualificationOperation||await deps.qualification?.()))throw Error('Original public qualification owns setup');
    const selected=customerSelectedMiniComputer(profile,assertRuntime),selectedId=selected.id??'original';
    if(request.action==='list'){
      const [draft,controls]=await Promise.all([choices.read(),setup.vmControls.state()]);assertRuntime();if(!allowed())throw Error('Original Host window changed');
      return computerLauncher.collection.list().map(profile=>({id:profile.id??'original',name:profile.profile===selected.profile?draft?.employeeName??('Mini computer '+profile.number):'Mini computer '+profile.number,selected:profile.profile===selected.profile,canDelete:profile.profile===selected.profile&&Boolean(setup.deleteComputer),
        controls:profile.profile===selected.profile?controls:{state:'unavailable' as const,canStart:false,canStop:false,canRestart:false}}));
    }
    if(request.action==='create'){ setup.assertSelectionIdle(); await computerLauncher.open(await computerLauncher.collection.create()); return; }
    if(request.action==='delete'){
      if(request.computerId!==selectedId||!setup.deleteComputer)throw Error('Open this employee in its managing Host window before deleting it');
      setup.assertSelectionIdle();assertWindow();
      const rootProfile=customerMiniComputerRoot(profile);
      await setup.deleteComputer();await choices.deleteChoices();
      await fs.promises.writeFile(path.join(profile,'employee-deleted-v1'),'deleted',{flag:'wx',mode:0o600});
      assertRuntime();
      // The deleted profile may no longer launch. Hand off to an existing native
      // Host owner; the root remains the management shell if none survives.
      try { const remaining=computerLauncher.collection.list();await computerLauncher.open(remaining[0]??{number:1,profile:rootProfile}); }
      finally { setTimeout(()=>app.quit(),100); }
      return;
    }
    if(request.action==='select'){
      const profile=computerLauncher.collection.list().find(profile=>(profile.id??'original')===request.computerId);
      if(!profile)throw Error('Original native computer required');await computerLauncher.open(profile);return;
    }
    if(request.action==='shutdown'&&request.computerId===selectedId){await setup.cancelAndStop();return;}
    throw Error('Open the selected mini computer to control it');
  });
  const readDownloadObservation = async (since:number,producerSourceCommit:string,viewer?:object) => {
      assertRuntime();const draft=await choices.read(),state=await setup.getState(),connection=await setup.getConnection();
      if(!draft?.primaryProvider||!draft.model||state.vm.runtime?.state!=='ready'||!state.vm.configuration?.employeeId)throw Error('Actual configured Windows guest required');
      const result=await connection.readDownloadObservation({provider:draft.primaryProvider,model:draft.model,employeeName:draft.employeeName,systemPrompt:draft.systemPrompt,producerSourceCommit,since,...(viewer?{viewer}:{})});
      if(result.runtime.employeeId!==state.vm.configuration.employeeId||acceptanceContract.canonical(draft)!==acceptanceContract.canonical(await choices.read()))throw Error('Original Windows configuration changed');
      const buildIdentity=result.buildIdentity;if(!buildIdentity||! /^[a-f0-9]{40}$/.test(buildIdentity.sourceCommit)||! /^[a-f0-9]{64}$/.test(buildIdentity.fingerprint))throw Error('Original observed Windows build required');
      return{configuration:{draftSha256:acceptanceContract.hash(acceptanceContract.canonical(draft)),nameSha256:acceptanceContract.hash(draft.employeeName),instructionsSha256:acceptanceContract.hash(draft.systemPrompt),provider:draft.primaryProvider,model:draft.model},
        guest:{vmId:connection.enrollment.vmId,enrollmentSha256:acceptanceContract.hash(acceptanceContract.canonical(connection.enrollment)),guestOwnerSha256:result.ownerSha256,guestIdentitySha256:result.guestIdentitySha256,providerIdentitySha256:result.providerIdentitySha256,guestSourceCommit:buildIdentity.sourceCommit,guestFingerprint:buildIdentity.fingerprint,modelSelectionSha256:result.selectionSha256,providerAccountSha256:result.accountSha256,configurationSha256:result.configurationSha256,factoryArchiveSha256:null,factoryCheckpointSha256:null},runtime:{...result.runtime,hostReadStartedAt:result.hostReadStartedAt,hostReadCompletedAt:result.hostReadCompletedAt,guestReadStartedAt:result.guestReadStartedAt,guestReadCompletedAt:result.guestReadCompletedAt},...(result.input?{input:{...result.input,hostReadStartedAt:result.hostReadStartedAt,hostReadCompletedAt:result.hostReadCompletedAt,guestReadStartedAt:result.guestReadStartedAt,guestReadCompletedAt:result.guestReadCompletedAt}}:{})};
      };
  const assertNoQualificationOwner = () => {
    const {rootDirectory}=require('../../host-setup-shared/src/native/customer-download-maintenance.cjs');
    if(fs.existsSync(path.join(rootDirectory(),'active.json')))throw new Error('Original native qualification still owns this host');
  };
  const joinOwnedSetup=async()=>{
    ++uiEpoch;clearUiRenewal();creationController?.abort();continuation?.abort();signIn?.abort();activation?.abort();setup.cancel();
    await Promise.allSettled([...pendingRequests]);await setup.cancelAndWait();
  };
  let disposing:Promise<void>|undefined;
  const dispose=()=>disposing??=(async()=>{closingRequests=true;await joinOwnedSetup();oauthAccounts.dispose();await disconnectGuest();platformSetup.adapter.dispose();closed=true;
    if(deps.registerIpc!==false)ipcMain.removeHandler('customer-first-party-setup');if(computerLauncher)ipcMain.removeHandler('customer-host-computers-v1');})().catch(error=>{disposing=undefined;if(!closed)closingRequests=false;throw error;});
  app.once('will-quit', dispose);
  return { platform: 'windows' as const, platformAdapter: platformSetup.adapter, vmControls: setup.vmControls, dispose, handleRequest,
    async readDirectMediaTransport() {
      assertRuntime();
      if (closed || closingRequests || setup.vmEngine !== 'openvmm') return null;
      const owner = await setup.vmControls.owner();
      if ((await setup.lifecycle.readState()).state !== 'running') return null;
      const after = await setup.vmControls.owner();
      if (JSON.stringify(owner) !== JSON.stringify(after)) throw Error('Original media transport owner changed');
      assertRuntime();
      if (closed || closingRequests) return null;
      return Object.freeze({ kind: 'openvmm-consomme-v1' as const, owner });
    },
    async invokeQualification(request:unknown){
      const qualification=await deps.qualification?.();
      if(!qualification||qualificationOperation)throw Error('Original idle public qualification required');
      await qualification.assert();
      if(qualificationOperation||signIn||activation)throw Error('Finish the current setup step before qualification');
      setup.assertSelectionIdle();
      const action=request&&typeof request==='object'?(request as Record<string,unknown>).action:undefined;
      if(!['state','detect-accounts','save','create-vm','activate-vm','check-native-setup','stop-vm'].includes(action as string))throw Error('Unsupported native qualification action');
      qualificationOperation=qualification;
      try{
        if(action==='stop-vm'){
          if(!Object.values(qualification.progress()).every(Boolean))throw Error('Complete original public proof before stopping its guest');
          const state=await setup.getState(),draft=await choices.readReady(),vmId=state.vm.vmId;
          if(state.vm.state!=='enrolled'||!vmId||!state.vm.configuration?.employeeId)throw Error('Original configured qualification guest required');
          await setup.assertEnrolledVm(vmId);await qualification.assert();
          const connection=await setup.getConnection();
          if (typeof draft.primaryProvider !== 'string' || !draft.primaryProvider ||
              typeof draft.model !== 'string' || !draft.model.trim())
            throw Error('Select and save a model before release verification');
          for(;;){
            assertWindow();await qualificationConsent();await setup.assertEnrolledVm(vmId);
            if((await setup.getState()).vm.vmId!==vmId)throw Error('Original qualification guest changed');
            const observed=await connection.readDownloadObservation({provider:draft.primaryProvider,model:draft.model,employeeName:draft.employeeName,systemPrompt:draft.systemPrompt,producerSourceCommit:qualification.sourceCommit,since:0,requireIdle:true});
            assertWindow();await qualificationConsent();await setup.assertEnrolledVm(vmId);
            if(acceptanceContract.canonical(draft)!==acceptanceContract.canonical(await choices.readReady()))throw Error('Original qualification choices changed');
            if(acceptanceContract.matches(CUSTOMER_DOWNLOAD_DRAIN_PENDING_SCHEMA,observed)){
              if(observed.providerInvocations===0&&observed.webRtcSessions===0||observed.hostReadStartedAt>observed.hostReadCompletedAt||observed.hostReadCompletedAt>Date.now()||observed.hostReadCompletedAt-observed.hostReadStartedAt>60000)throw Error('Original native drain projection is inconsistent');
              // Only the closed authenticated known-busy projection retries.
              // Unknown work, transport failures and revoked custody still deny.
              await new Promise<void>(resolve=>setTimeout(resolve,1000));continue;
            }
            if(observed.runtime?.employeeId!==state.vm.configuration.employeeId||observed.runtime.sessionState!=='completed'||!observed.runtime.nativeToolChecks)throw Error('Original completed qualification work required');
            break;
          }
          await setup.assertEnrolledVm(vmId);await qualification.assert();
          if((await setup.getState()).vm.vmId!==vmId)throw Error('Original qualification guest changed');
        }
        if(action==='create-vm'&&(request as {input?:unknown}).input===undefined){
          if(!await installationMedia.licenseConfirmed())throw Error('Original Windows license acknowledgment required');
          return await executeRequest({action,input:{accepted:true,termsVersion:computerSetupTerms.windows.version,media:'downloaded'}});
        }
        return await executeRequest(request);
      }finally{qualificationOperation=undefined;}
    },
    catalogStorage: choices.catalogStorage,
    assertSelectionIdle() { if (signIn || activation) throw Error('Finish the current setup step first'); setup.assertSelectionIdle(); },
    async describeComputer() {
      const state = await setup.getState(), draft = await choices.read();
      return { name: draft?.employeeName ?? 'New employee', controls: state.vm.state === 'enrolled' ? await setup.vmControls.state() :
        { state: 'unavailable' as const, canStart: false, canStop: false, canRestart: false } };
    },
    async shutdownComputer() { await setup.vmControls.execute('stop'); },
    openDevelopmentWindowsSetup:async()=>{assertRuntime();assertNoQualificationOwner();if(app.isPackaged||process.env.NODE_ENV!=='development'||creationController||continuation)throw Error('Idle source Windows setup required');const current=await setup.getState();if(current.vm.state!=='setup'||!current.vm.vmId)throw Error('Existing source Windows installation required');await setup.openVm();},
    developmentInstallerConsole:()=>{assertRuntime();if(app.isPackaged)throw Error('Source installer console required');return setup.developmentInstallerConsole();},
    stopOriginalVm: (forHostClose = false) => setup.cancelAndStop(forHostClose),
    closeOriginalVm:async(intent:CustomerHostVmCloseIntent)=>{const previous=closingRequests;let saved=false;closingRequests=true;try{await joinOwnedSetup();await setup.closeOriginalVm(intent);saved=true;}finally{if((!saved||intent!=='host-close')&&!previous)closingRequests=false;}},
    verifyPublicRelease:async(data:{selector:CustomerPublicReleaseCheck;requestId:string;buildFingerprint?:string;observe?:true})=>{
      assertRuntime();assertNoQualificationOwner();const state=await setup.getState(),draft=await choices.read();
      if(state.vm.runtime?.state!=='ready'||!state.vm.configuration?.employeeId||!draft)throw Error('Original configured Windows guest required');
      const connection=await setup.getConnection(),result=await connection.verifyPublicRelease({...data,employeeId:state.vm.configuration.employeeId});
      if(result.employeeId!==state.vm.configuration.employeeId||result.vmId!==connection.enrollment.vmId||result.provider!==draft.primaryProvider||result.model!==draft.model||acceptanceContract.canonical(draft)!==acceptanceContract.canonical(await choices.read()))throw Error('Original release verification configuration changed');
      assertRuntime();assertNoQualificationOwner();if((await setup.getState()).vm.configuration?.employeeId!==result.employeeId)throw Error('Original configured agent changed');return result;
    },
    readDownloadObservation,
    refreshDevelopmentProductUi:async(connection:CustomerHostProductConnection)=>{if(!deps.developmentApplication||app.isPackaged)throw Error('Original development application required');if(!setup.refreshDevelopmentApplication)throw Error('Original development application refresh unavailable');const detach=connection.detach;if(typeof detach!=='function')throw Error('Original development connection detach unavailable');if(!await setup.refreshDevelopmentApplication(()=>detach.call(connection)))return connection;const updated=await setup.getConnection();if(!updated.openProductUi)throw Error('Original development product UI unavailable');return updated.openProductUi();},
    readDevelopmentRuntimeDiagnostics:(identityOnly=false,detail:'complete'|'native-tabs'='complete')=>{if(!deps.developmentApplication||app.isPackaged)throw Error('Original development runtime required');return setup.readDevelopmentRuntimeDiagnostics(identityOnly,false,false,false,detail);},
    originalDevelopmentGuest:()=>{assertRuntime();assertNoQualificationOwner();return setup.originalDevelopmentGuest();},
    reloadDevelopmentRuntime:(input:import('../../host-setup-shared/src/contracts/customer-windows-original-source-request').CustomerWindowsRuntimeReload)=>{assertRuntime();assertNoQualificationOwner();if(customerWindowsStoreMode()!=='local-test')throw Error('Original local-test Host required');return setup.reloadDevelopmentRuntime(input);},
    inspectCurrentCustomerUpdate:() => { assertNoQualificationOwner();return setup.inspectCurrentCustomerUpdate(); },
    readHostUpdateIdentity:async()=>{assertRuntime();assertNoQualificationOwner();const preservation=await setup.inspectCurrentCustomerUpdate();if(preservation.powerState!=='running')throw Error('Original running customer guest required');const connection=await setup.getConnection();return{preservation,guest:connection.enrollment};},
    prepareCurrentCustomerUpdate:(producerSourceCommit:string,detach:() => Promise<void>) => { assertNoQualificationOwner();return setup.prepareCurrentCustomerUpdate(async () => {
      const observed = await readDownloadObservation(0, producerSourceCommit);
      return acceptanceContract.hash(acceptanceContract.canonical({configuration:observed.configuration, guest:observed.guest, employeeId:observed.runtime.employeeId}));
    }, detach); },
    assertDownloadCleanup:async()=>{
      // UI guestPower groups non-running states. Only the native resource
      // snapshot's exact poweroff predicate proves shutdown for qualification.
      const resources=await setup.readResources();
      if(!resources.stopped)throw Error('Original Windows guest shutdown remains unconfirmed');
    },
    openReadyProductUi:async()=>{
    assertRuntime();const state=await platformSetup.adapter.getSetupState(platformSetup.currentId(), new AbortController().signal);
    if(!canOpenCustomerHostProduct(state))return null;
    return(await setup.getConnection()).openProductUi();
  } };
}
