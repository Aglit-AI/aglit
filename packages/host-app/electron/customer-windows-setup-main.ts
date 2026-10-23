import {createCustomerWindowsQualificationMedia} from './customer-windows-qualification-media';
import {CUSTOMER_DOWNLOAD_DRAIN_PENDING_SCHEMA} from './customer-download-guest-observation';
import type {CustomerDownloadQualification} from './customer-download-observer';
import { bootstrapCustomerHostComputer } from '../../host-setup-shared/src/contracts/customer-host-platform-adapter';
import type {CustomerPublicReleaseCheck} from '../../host-setup-shared/src/contracts/customer-public-release-check';
import fs from 'node:fs';
import path from 'node:path';
import { customerVmResourceLimits, parseCustomerVmResources } from '../../host-setup-shared/src/contracts/customer-vm-resources';
import os from 'node:os';
import type { CustomerHostProductConnection } from './customer-host-sdk';
import { isCustomerHostSetupEntry, isCustomerHostSetupRequestEntry, isCustomerHostVmSettingsEntry } from '../../host-setup-shared/src/contracts/customer-host-console';
import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell, type IpcMainInvokeEvent } from 'electron';
import { createCustomerWindowsSetup } from './customer-windows-setup';
import { createCustomerWindowsSetupStorage } from './customer-windows-setup-storage';
import { isCustomerHostRuntime } from './customer-host-runtime';
import { parseCustomerLocalDraft } from './customer-local-setup-storage';
import { createCustomerWindowsAccounts } from './customer-windows-accounts';
import { openCustomerDeviceConsole } from './customer-device-console';
import { parseCustomerNativeValidation, customerLocalProviderConnectionSchema, type CustomerLocalNativeValidation } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import {installedCustomerWindowsGuestBaseline} from './customer-windows-guest-baseline-install';
import {parseCustomerWindowsConfiguredAgent} from '../../host-setup-shared/src/contracts/customer-windows-configured-agent';
const acceptanceContract=require('../../host-setup-shared/src/contracts/customer-download-native-acceptance.cjs');

const actions = ['read-vm-control', 'start-vm', 'restart-vm', 'read-resources', 'save-resources', 'stop-for-resources', 'state', 'save', 'detect-accounts', 'prepare-windows', 'install-vm-engine',
  'open-windows-download', 'connect-provider', 'create-vm', 'open-vm-setup', 'enroll-windows-vm', 'activate-vm', 'stop-vm', 'open-devices', 'check-native-setup'] as const;

/** OS-owned Windows setup, exposed only to the app's fixed first-party main frame. */
export function mountCustomerWindowsFirstPartySetup(deps: {
  window(): BrowserWindow | null;
  origin: string;
  profile?: string;
  registerIpc?: boolean;
  qualification?():Promise<CustomerDownloadQualification|null>;
  active?:()=>boolean;
  onGuestReady?:(connection:CustomerHostProductConnection)=>Promise<void>;
  onGuestDisconnected?:()=>Promise<void>;
}) {
  const entry = new URL('/setup/local-employee', deps.origin).href;
  const profile = deps.profile ?? app.getPath('userData');
  let closed = false;
  let qualificationOperation:CustomerDownloadQualification|undefined;
  const qualificationConsent=async()=>{
    if(!qualificationOperation)return false;
    if(await deps.qualification?.()!==qualificationOperation)throw Error('Original native qualification changed');
    await qualificationOperation.assert();return true;
  };
  let detectedAccounts: Awaited<ReturnType<ReturnType<typeof createCustomerWindowsSetup>['detectAccounts']>> = [];
  let nativeValidation: CustomerLocalNativeValidation | undefined;
  let validationVmId: string | undefined;
  let validationEpoch = 0;
  let signIn:AbortController|undefined,activation:AbortController|undefined;
  let signInClosed:Promise<void>|undefined,activationClosed:Promise<void>|undefined;
  const assertRuntime = () => {
    if (closed || process.platform !== 'win32' || !isCustomerHostRuntime()) throw new Error('Installed Windows customer setup required');
  };
  const assertWindow = (allowQualification=true) => {
    assertRuntime();
    if(deps.active?.()===false)throw Error('Standby cannot change original native setup');
    const window = deps.window();
    if (!window || window.isDestroyed() || window.webContents.isDestroyed() || !(allowQualification&&qualificationOperation||isCustomerHostSetupEntry(window.webContents.getURL(), entry) || isCustomerHostVmSettingsEntry(window.webContents.getURL())))
      throw new Error('Open local setup to continue');
    return window;
  };
  const choices = createCustomerWindowsSetupStorage({ profile, assertRuntime, protectedStorage: safeStorage });
  let setup: ReturnType<typeof createCustomerWindowsSetup>;
  const installationMedia=createCustomerWindowsQualificationMedia(async()=>await deps.qualification?.()??null);
  const accounts = createCustomerWindowsAccounts({ profile, home: app.getPath('home'),
    assertRuntime, protectedStorage: safeStorage,
    assertEnrolledVm: vmId => setup.assertEnrolledVm(vmId),
    assertImportConsent: async (providers, vmId) => {
      if(await qualificationConsent()){assertWindow();return;}
      const result = await dialog.showMessageBox(assertWindow(), { type: 'question', title: 'Use your AI accounts?',
        message: 'Copy your selected AI accounts to this mini computer?',
        detail: `Copy ${providers.join(', ')} to ${vmId} over its verified private guest connection. Aglit reads only the standard login files for this Windows user, stores an encrypted local copy, and preserves the original logins. Credentials never appear here.`,
        buttons: ['Cancel', 'Copy accounts'], defaultId: 0, cancelId: 0, noLink: true });
      assertWindow(); if (result.response !== 1) throw new Error('Account copy cancelled');
    },
  });
  setup = createCustomerWindowsSetup({
    profile, assertRuntime, protectedStorage: safeStorage, accounts,
    assertControlActive: () => { assertRuntime(); if (deps.active?.() === false) throw Error('Original Host VM control is inactive'); },
    connectGuest: async connection => { assertRuntime(); await deps.onGuestReady?.(await connection.openProductUi()); },
    disconnectGuest: async () => { assertRuntime(); await deps.onGuestDisconnected?.(); },
    prepareGuest: async (connection, signal) => {
      const draft = await choices.readReady();
      assertWindow();
      parseCustomerLocalDraft(draft);
      if (draft.primaryProvider !== 'codex' || draft.providers.some(provider => provider !== 'codex'))
        throw new Error('This Windows setup requires its supported Codex connection');
      if (!draft?.primaryProvider || !draft.model) throw new Error('Connect Codex and choose a model before finishing setup');
      const vmId = connection.enrollment.guestHardwareId;
      await setup.assertEnrolledVm(vmId);
      const references = await accounts.importSelected(draft.providers, vmId, signal);
      await connection.copyProviderAccounts(references, reference => accounts.credential(reference), signal);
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
      if (draft.primaryProvider !== 'codex' || draft.providers.some(provider => provider !== 'codex'))
        throw new Error('This Windows setup requires its supported Codex connection');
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
      const descriptions = {
        'install-mini-computer-engine': ['Install the mini computer engine?', 'Download the verified free Oracle VirtualBox base package. Windows guides you through its installer and driver permissions. No Extension Pack is installed.'],
        'prepare-windows': ['Prepare Windows?', 'Open Windows Features so you can enable Windows Hypervisor Platform. Windows may require a restart. Aglit does not restart your computer.'],
        'create-mini-computer': ['Create your mini computer?', 'Create a separate Windows mini computer on this physical computer. Existing virtual machines and personal files are preserved.'],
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
    selectWindowsIso: async () => {
      const result = await dialog.showOpenDialog(assertWindow(), { title: 'Choose the Windows download for your mini computer',
        properties: ['openFile'], filters: [{ name: 'Windows installation image', extensions: ['iso'] }] });
      assertWindow();
      return result.canceled ? null : result.filePaths.length === 1 ? result.filePaths[0] : null;
    },
    launchVendorInstaller: async file => { assertWindow(); const error = await shell.openPath(file); if (error) throw new Error('Windows could not open the verified installer'); },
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
  const handleRequest = async (event: IpcMainInvokeEvent, request: unknown) => {
    const window = assertWindow(false);
    const action = request && typeof request === 'object' ? (request as Record<string, unknown>).action : undefined;
    if (event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame ||
        !isCustomerHostSetupRequestEntry(event.senderFrame.url, entry, action))
      throw new Error('Native setup requires its own main frame');
    if(action!=='state'&&(qualificationOperation||await deps.qualification?.()))throw Error('Original public qualification owns setup');
    return executeRequest(request);
  };
  const executeRequest=async(request:unknown)=>{
    if(qualificationOperation)await qualificationConsent();
    const window=assertWindow();
    if(!request||typeof request!=='object'||Array.isArray(request))throw Error('Invalid Windows setup request');
    const fields = request as Record<string, unknown>;
    if (Object.keys(fields).some(key => !['action', 'input'].includes(key)) ||
        !actions.some(action => action === fields.action) || (!['save', 'save-resources', 'connect-provider'].includes(fields.action as string) && fields.input !== undefined))
      throw new Error('Invalid Windows setup request');
    if(fields.action==='connect-provider'&&(!fields.input||typeof fields.input!=='object'||Array.isArray(fields.input)||
      Object.keys(fields.input).sort().join(',')!==customerLocalProviderConnectionSchema.required.join(',')||
      (fields.input as Record<string,unknown>).provider!=='codex'||(fields.input as Record<string,unknown>).source!=='new-login'))throw Error('Invalid Codex sign-in request');
    if((signIn||activation)&&!['state','read-vm-control','read-resources','detect-accounts','stop-vm'].includes(fields.action as string))throw Error('Finish or cancel the current setup step first');
    if (fields.action === 'save') parseCustomerLocalDraft(fields.input);
    if (fields.action === 'save-resources') parseCustomerVmResources(fields.input, customerVmResourceLimits(os.cpus().length, os.totalmem()));
    if (fields.action === 'read-resources') { const state = await setup.readResources(); assertWindow(); return state; }
    if (fields.action === 'read-vm-control') { const state = await setup.vmControls.state(); assertWindow(); return state; }
    if (fields.action === 'start-vm' || fields.action === 'restart-vm') {
      validationEpoch++; nativeValidation = undefined; validationVmId = undefined;
      await setup.vmControls.execute(fields.action === 'start-vm' ? 'start' : 'restart');
      assertWindow(); return setup.vmControls.state();
    }
    if (fields.action === 'save-resources') { const state = await setup.saveResources(fields.input); assertWindow(); return state; }
    if (fields.action === 'stop-for-resources') { const state = await setup.stopForResources(deps.onGuestDisconnected); assertWindow(); return state; }
    if (fields.action === 'state') {
      let state = await setup.getState();
      const saved = await choices.readStatus();
      const draft = saved?.draft ?? null;
      const epoch = validationEpoch;
      if (validationVmId && state.vm.vmId !== validationVmId) { nativeValidation = undefined; validationVmId = undefined; }
      if (state.vm.state === 'enrolled' && state.vm.vmId && (state.vm.configuration?.agentId || validationVmId === state.vm.vmId)) {
        try { await readValidation('status', state.vm.vmId); }
        catch { if(epoch===validationEpoch){nativeValidation = { state: 'revoked', reason: 'owner-or-invocation-changed' }; validationVmId = state.vm.vmId;} }
      }
      assertWindow();
      state = await setup.getState();
      assertWindow();
      const visibleValidation = epoch === validationEpoch && validationVmId === state.vm.vmId ? nativeValidation : undefined;
      return { ...state, localSetupAvailable: true, requiresConfigurationSave: saved?.requiresSave ?? false, detectedAccounts, draft,
        vm: { ...state.vm, ...(visibleValidation ? { nativeValidation: visibleValidation } : {}) } };
    }
    if (fields.action === 'save') {
      const next = parseCustomerLocalDraft(fields.input);
      if (next.primaryProvider !== 'codex' || next.providers.some(provider => provider !== 'codex'))
        throw new Error('This Windows setup requires its supported Codex connection');
      const current = await choices.readStatus();
      return setup.saveChoices(next, current?.draft ?? null, async () => { assertWindow(); return choices.save(next); }, current?.requiresSave ?? false);
    }
    if (fields.action === 'check-native-setup') {
      const current = await setup.getState();
      assertWindow();
      if (current.vm.state !== 'enrolled' || !current.vm.vmId) throw new Error('Start your AI inside the connected mini computer first');
      await readValidation('start', current.vm.vmId);
      return { success: true };
    }
    if(fields.action==='connect-provider'){
      if(signIn)throw Error('Codex sign-in already pending');
      const controller=new AbortController();signIn=controller;
      let resolveClosed!:()=>void;signInClosed=new Promise<void>(resolve=>{resolveClosed=resolve;});
      const abort=()=>controller.abort();window.webContents.once('destroyed',abort);
      try{
        const connection=await setup.getConnection(),id=connection.enrollment.guestHardwareId;
        await accounts.signInCodex(id,controller.signal,async()=>{assertWindow();await setup.assertEnrolledVm(id);});
        detectedAccounts=await setup.detectAccounts();assertWindow();return{success:true};
      }finally{window.webContents.removeListener('destroyed',abort);if(signIn===controller){signIn=undefined;signInClosed=undefined;}resolveClosed();}
    }
    if (fields.action === 'detect-accounts') { detectedAccounts = await setup.detectAccounts(); assertWindow(); return { success: true }; }
    if (fields.action === 'open-devices') return openCustomerDeviceConsole(assertWindow);
    if (fields.action === 'prepare-windows') return setup.prepareWindows();
    if (fields.action === 'install-vm-engine') return setup.installEngine();
    if (fields.action === 'open-windows-download') return setup.openWindowsDownload();
    if (fields.action === 'create-vm') { validationEpoch++; nativeValidation = undefined; validationVmId = undefined; return setup.createVm(); }
    if (fields.action === 'open-vm-setup') return setup.openVm();
    if (fields.action === 'enroll-windows-vm') { validationEpoch++; nativeValidation = undefined; validationVmId = undefined; return setup.enrollVm(); }
    if (fields.action === 'activate-vm') {
      await choices.readReady();
      validationEpoch++; nativeValidation = undefined; validationVmId = undefined;
      const window=assertWindow();
      const controller=new AbortController(),abort=()=>{controller.abort();setup.cancel();};activation=controller;
      let resolveClosed!:()=>void;activationClosed=new Promise<void>(resolve=>{resolveClosed=resolve;});
      window.webContents.once('destroyed',abort);
      let result:Awaited<ReturnType<typeof setup.activateVm>>;
      try{
        const connection=await setup.getConnection(),computerId=connection.enrollment.guestHardwareId;
        const assertComputer=async(id:string)=>{assertWindow();controller.signal.throwIfAborted();await setup.assertEnrolledVm(id);controller.signal.throwIfAborted();};
        result=await bootstrapCustomerHostComputer({
          hasCodexLogin:async id=>{await assertComputer(id);return accounts.hasCodexLogin(id);},
          signInCodex:async(id,signal)=>{await assertComputer(id);await accounts.signInCodex(id,signal,()=>assertComputer(id));detectedAccounts=await setup.detectAccounts();},
          bootstrapComputer:async id=>{await assertComputer(id);return setup.activateVm();},
        },computerId,controller.signal);
        const state=await setup.getState();assertWindow();controller.signal.throwIfAborted();
        if(deps.onGuestReady&&['installed','ready'].includes(state.vm.configuration?.state??''))await deps.onGuestReady(await(await setup.getConnection()).openProductUi());
        return result;
      }finally{window.webContents.removeListener('destroyed',abort);if(activation===controller){activation=undefined;activationClosed=undefined;}resolveClosed();}
    }
    if (fields.action === 'stop-vm') {
      const continuations=[signInClosed,activationClosed];
      signIn?.abort();activation?.abort();await setup.cancelAndWait();await Promise.all(continuations);
      validationEpoch++; nativeValidation = undefined; validationVmId = undefined;
      const state = await setup.getState();
      if (state.vm.state === 'enrolled' && ['installed', 'ready'].includes(state.vm.configuration?.state ?? ''))
        return setup.vmControls.execute('stop');
      await deps.onGuestDisconnected?.(); return setup.stopVm();
    }
    throw new Error('Windows setup step unavailable');
  };
  if (deps.registerIpc !== false) ipcMain.handle('customer-first-party-setup', handleRequest);
  const readDownloadObservation = async (since:number,producerSourceCommit:string,viewer?:object) => {
      assertRuntime();const draft=await choices.read(),state=await setup.getState(),connection=await setup.getConnection();
      if(!draft?.primaryProvider||!draft.model||state.vm.runtime?.state!=='ready'||!state.vm.configuration?.agentId)throw Error('Actual configured Windows guest required');
      const result=await connection.readDownloadObservation({provider:draft.primaryProvider,model:draft.model,employeeName:draft.employeeName,systemPrompt:draft.systemPrompt,producerSourceCommit,since,...(viewer?{viewer}:{})});
      if(result.runtime.agentId!==state.vm.configuration.agentId||acceptanceContract.canonical(draft)!==acceptanceContract.canonical(await choices.read()))throw Error('Original Windows configuration changed');
      const baseline=installedCustomerWindowsGuestBaseline();
      return{configuration:{draftSha256:acceptanceContract.hash(acceptanceContract.canonical(draft)),nameSha256:acceptanceContract.hash(draft.employeeName),instructionsSha256:acceptanceContract.hash(draft.systemPrompt),provider:draft.primaryProvider,model:draft.model},
        guest:{vmId:connection.enrollment.vmId,enrollmentSha256:acceptanceContract.hash(acceptanceContract.canonical(connection.enrollment)),guestOwnerSha256:result.ownerSha256,guestIdentitySha256:result.guestIdentitySha256,providerIdentitySha256:result.providerIdentitySha256,guestSourceCommit:baseline.sourceCommit,guestFingerprint:baseline.baselineFingerprint,modelSelectionSha256:result.selectionSha256,providerAccountSha256:result.accountSha256,configurationSha256:result.configurationSha256,factoryArchiveSha256:null,factoryCheckpointSha256:null},runtime:{...result.runtime,hostReadStartedAt:result.hostReadStartedAt,hostReadCompletedAt:result.hostReadCompletedAt,guestReadStartedAt:result.guestReadStartedAt,guestReadCompletedAt:result.guestReadCompletedAt},...(result.input?{input:{...result.input,hostReadStartedAt:result.hostReadStartedAt,hostReadCompletedAt:result.hostReadCompletedAt,guestReadStartedAt:result.guestReadStartedAt,guestReadCompletedAt:result.guestReadCompletedAt}}:{})};
      };
  const assertNoQualificationOwner = () => {
    const {rootDirectory}=require('../../host-setup-shared/src/native/customer-download-maintenance.cjs');
    if(fs.existsSync(path.join(rootDirectory(),'active.json')))throw new Error('Original native qualification still owns this host');
  };
  const dispose = () => { closed = true; signIn?.abort();activation?.abort(); setup.cancel(); if (deps.registerIpc !== false) ipcMain.removeHandler('customer-first-party-setup'); };
  app.once('will-quit', dispose);
  return { platform: 'windows' as const, vmControls: setup.vmControls, dispose, handleRequest,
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
          if(state.vm.state!=='enrolled'||!vmId||!state.vm.configuration?.agentId)throw Error('Original configured qualification guest required');
          await setup.assertEnrolledVm(vmId);await qualification.assert();
          const connection=await setup.getConnection();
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
            if(observed.runtime?.agentId!==state.vm.configuration.agentId||observed.runtime.sessionState!=='completed'||!observed.runtime.nativeToolChecks)throw Error('Original completed qualification work required');
            break;
          }
          await setup.assertEnrolledVm(vmId);await qualification.assert();
          if((await setup.getState()).vm.vmId!==vmId)throw Error('Original qualification guest changed');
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
    verifyPublicRelease:async(data:{selector:CustomerPublicReleaseCheck;requestId:string;buildFingerprint?:string;observe?:true})=>{
      assertRuntime();assertNoQualificationOwner();const state=await setup.getState(),draft=await choices.read();
      if(state.vm.runtime?.state!=='ready'||!state.vm.configuration?.agentId||!draft)throw Error('Original configured Windows guest required');
      const connection=await setup.getConnection(),result=await connection.verifyPublicRelease({...data,agentId:state.vm.configuration.agentId});
      if(result.agentId!==state.vm.configuration.agentId||result.vmId!==connection.enrollment.vmId||result.provider!==draft.primaryProvider||result.model!==draft.model||acceptanceContract.canonical(draft)!==acceptanceContract.canonical(await choices.read()))throw Error('Original release verification configuration changed');
      assertRuntime();assertNoQualificationOwner();if((await setup.getState()).vm.configuration?.agentId!==result.agentId)throw Error('Original configured agent changed');return result;
    },
    readDownloadObservation,
    inspectCurrentCustomerUpdate:() => { assertNoQualificationOwner();return setup.inspectCurrentCustomerUpdate(); },
    readHostUpdateIdentity:async()=>{assertRuntime();assertNoQualificationOwner();const preservation=await setup.inspectCurrentCustomerUpdate();if(preservation.powerState!=='running')throw Error('Original running customer guest required');const connection=await setup.getConnection();return{preservation,guest:connection.enrollment};},
    prepareCurrentCustomerUpdate:(producerSourceCommit:string,detach:() => Promise<void>) => { assertNoQualificationOwner();return setup.prepareCurrentCustomerUpdate(async () => {
      const observed = await readDownloadObservation(0, producerSourceCommit);
      return acceptanceContract.hash(acceptanceContract.canonical({configuration:observed.configuration, guest:observed.guest, agentId:observed.runtime.agentId}));
    }, detach); },
    assertDownloadCleanup:async()=>{
      // UI guestPower groups non-running states. Only the native resource
      // snapshot's exact poweroff predicate proves shutdown for qualification.
      const resources=await setup.readResources();
      if(!resources.stopped)throw Error('Original Windows guest shutdown remains unconfirmed');
    },
    openReadyProductUi:async()=>{
    assertRuntime();const state=await setup.getState();
    if(!['installed','ready'].includes(state.vm.configuration?.state??''))return null;
    return(await setup.getConnection()).openProductUi();
  } };
}
