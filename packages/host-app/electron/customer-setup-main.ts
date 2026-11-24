import {parseCustomerVmDiskResize,parseCustomerVmDiskResizeResourceWrite} from '../../host-setup-shared/src/contracts/customer-host-vm-control';
import {customerGuestConfigurationFailure} from './customer-guest-configuration';
import {isCustomerGuestPublisherFailureReason} from './customer-guest-model-selection';
import {computerSetupTermsForImage} from '../../host-setup-shared/src/contracts/customer-computer-setup-image-terms';
import {isCustomerMacStoreRuntime,isAdmittedCustomerMacStoreRuntime,type AdmittedMacStoreRuntime} from './customer-mac-store-runtime';
import { parseComputerSetupInput, computerSetupTermUrl, computerSetupTerms } from '../../host-setup-shared/src/contracts/customer-computer-setup';
import { customerNativeBootstrapPhaseLabel } from '../../host-setup-shared/src/contracts/customer-native-bootstrap-progress';
import type {CustomerDownloadQualification} from './customer-download-observer';
import {customerHostStartupAction,customerHostUnfinishedSetupCheckpoint} from '../../host-setup-shared/src/contracts/customer-host-vm-lifecycle';
import { bootstrapCustomerHostComputer } from '../../host-setup-shared/src/contracts/customer-host-platform-adapter';
import { customerVmResourceLimits, parseCustomerVmResources } from '../../host-setup-shared/src/contracts/customer-vm-resources';
import type { CustomerNativeVmControls } from './customer-host-vm-control';
import os from 'node:os';
import fs from 'node:fs';
import { readHostFreeGB } from './customer-computer-resources';
import {createHash,randomUUID} from 'node:crypto';
import { isCustomerHostSetupRequestEntry } from '../../host-setup-shared/src/contracts/customer-host-console';
import path from 'node:path';
import { app, ipcMain, BrowserWindow, shell } from 'electron';
import type { FileStorageManager } from '../../host-setup-shared/src/contracts/customer-host-record-storage';
import type { mountCustomerControllerAccounts } from './customer-controller-accounts';
import type { NativeCustomerGuestEnrollment } from './customer-mac-guest-authority';
import { isCustomerHostRuntime } from './customer-host-runtime';
import { CustomerMacGuestCustody,type CustomerMacGuestCustodyDependencies } from './customer-mac-guest-custody';
import { CustomerMacStoreCustody } from './customer-mac-store-custody';
import { NativeCustomerMacGuestAuthority } from './customer-mac-guest-authority';
import type { LocalMacGuestOptions, LocalMacGuestStatus } from './local-mac-guest';
import { createCustomerLocalOsOwner, sameLocalOsSession, type CustomerLocalOsPrincipal } from './customer-local-os-owner';
import { customerLocalSetupStorage, parseCustomerLocalDraft } from './customer-local-setup-storage';
import type { CustomerAccountDetection } from './customer-account-discovery';
import { copyCustomerGuestAccounts } from './customer-guest-account-copy';
import { customerProviderCopyState } from './customer-provider-copy-state';
import { installCustomerGuestLocalOwner } from './customer-guest-local-owner';
import { readCustomerGuestCompletedConfiguration } from './customer-guest-completed-configuration';
import { provisionCustomerGuestPhoneBridge } from './customer-guest-phone-bridge';
import { bootstrapCustomerGuestNative } from './customer-guest-native-bootstrap';
import { resumeCustomerGuestApp } from './customer-mac-guest-provisioning';
import {getMacDevelopmentSourceCapability} from './customer-mac-development-capability';
import { inspectCustomerHostPlatform } from './customer-host-platform';
import { mountCustomerWindowsFirstPartySetup } from './customer-windows-setup-main';
import { requestCustomerGuestNativeValidation } from './customer-guest-native-validation';
import {readCustomerMacDownloadObservation} from './customer-download-guest-observation';
import {installedCustomerGuestBaseline} from './customer-guest-baseline';
const acceptanceContract=require('../../host-setup-shared/src/contracts/customer-download-native-acceptance.cjs');
import { customerLocalProviders, customerMacLocalProviders, customerLocalProviderConnectionSchema, parseCustomerLocalNativeSetupComplete, type CustomerLocalNativeSetupComplete, type CustomerLocalProvider, type CustomerLocalNativeValidation, type CustomerLocalDraft } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import { customerOAuthAccountRequestSchema, parseCustomerOAuthAccountRequest, type CustomerModelAccountView } from '../../host-setup-shared/src/contracts/customer-oauth-account';

// Internal first-party IPC contract. The read-only task inspection preload does
// not expose this channel. No principals, file paths or launch commands are inputs.
export const customerSetupRequestSchema = {
  actions: ['resize-vm-disk', 'open-setup-terms', 'read-vm-control', 'start-vm', 'restart-vm', 'read-resources', 'save-resources', 'stop-for-resources', 'state', 'save', 'detect-accounts', 'connect-provider', 'oauth-provider', 'choose-downloaded-factory', 'create-vm', 'open-vm-setup', 'vm-instructions', 'enroll-vm', 'activate-vm', 'stop-vm', 'open-devices', 'check-native-setup'] as const,
  fields: ['action', 'input'] as const,
  providers: customerLocalProviders,
  providerConnection: customerLocalProviderConnectionSchema,
  oauthProvider: customerOAuthAccountRequestSchema,
};

import type {OriginalDesktopSourceGuest} from './customer-desktop-source-receiver';
export function mountCustomerSetup(deps: {
  profile?: string;
  macStoreRuntime?:Readonly<AdmittedMacStoreRuntime>;
  sourceDevelopment?:{start(enrollment:Readonly<NativeCustomerGuestEnrollment>,ssh:readonly string[],destination:string,signal:AbortSignal):Promise<void>};
  registerIpc?: boolean;
  qualification?():Promise<CustomerDownloadQualification|null>;
  storage: Pick<FileStorageManager, 'get' | 'put'>;
  accounts: Pick<ReturnType<typeof mountCustomerControllerAccounts>, 'listExisting' | 'credential' | 'signInCodex' | 'codexModels' | 'oauthAccount'>;
  guestModels: (input: { enrollment: NativeCustomerGuestEnrollment; sshArgs: readonly string[]; destination: string; signal: AbortSignal;
    assertLive(): Promise<void>; assertOwner(): Promise<unknown>; provider: 'codex' | 'grok' | 'claude' | 'muse' | 'antigravity';
    selectedAccountId: string; browserAccountId?: string; existingEmployeeId?: string; employeeName: string; systemPrompt: string; model: string }) => Promise<{ close(): Promise<void>; configuration: Promise<{ employeeId: string }> }>;
  window: () => BrowserWindow | null;
  origin: string;
  active?():boolean;
  status(): LocalMacGuestStatus;
  startGuest(options: LocalMacGuestOptions): Promise<unknown>;
  stopGuest(): Promise<unknown>;
  openProduct(): Promise<void>;
  focusGuestWindow?(): Promise<boolean>;
  isOriginalGuestVmSettingsEntry?(value:string,action:unknown):boolean;
}) {
  if (process.platform === 'win32') return {...mountCustomerWindowsFirstPartySetup(deps),originalDevelopmentGuest:async():Promise<OriginalDesktopSourceGuest|undefined>=>undefined};
  if(isCustomerMacStoreRuntime()&&!isAdmittedCustomerMacStoreRuntime(deps.macStoreRuntime))throw Error('Admitted native App Store setup required');
  const setupPlatform=isCustomerMacStoreRuntime()?'macStore':'mac';
  const entry = new URL('/setup/local-employee', deps.origin).href;
  const isEntry=(value:string,action:unknown)=>isCustomerHostSetupRequestEntry(value,entry,action)||deps.isOriginalGuestVmSettingsEntry?.(value,action)===true;
  let closed = false;
  let qualificationOperation:CustomerDownloadQualification|undefined;
  const qualificationConsent=async()=>{
    if(!qualificationOperation)return false;
    if(await deps.qualification?.()!==qualificationOperation)throw Error('Original native qualification changed');
    await qualificationOperation.assert();return true;
  };
  let configurationSaving = false;
  let vmOperationPending = false;
  let hostUpdatePreparing = false;
  let detectedAccounts: CustomerAccountDetection[] = [];
  let modelAccounts: CustomerModelAccountView[] = [];
  const active = new Set<AbortController>();
  const nativeGuidance = new Map<string, readonly string[]>();
  const nativeValidation = new Map<string, {
    request(action: 'start' | 'status'): Promise<CustomerLocalNativeValidation>;
    observation(since:number,producerSourceCommit:string,viewer?:object):Promise<any>;
    enrollment:NativeCustomerGuestEnrollment;
    status?: CustomerLocalNativeValidation;
  }>();
  const assertRuntime = () => {
    if (closed || !isCustomerHostRuntime()) throw new Error('Packaged customer setup required');
  };
  const profile = deps.profile ?? app.getPath('userData');
  let observedRuntimeFailure: string | undefined;
  let lastSetupFailure: { error: string; at: number; count: number } | undefined;
  const recordBootstrapFailure = (stage: 'activation' | 'runtime-state' | 'owner' | 'accounts' | 'prerequisites' | 'model-handoff' | 'model-configuration', error: unknown) => {
    // runtime-state failures already reach the screen through vm.runtime.error.
    if (stage !== 'runtime-state') lastSetupFailure = { error: error instanceof Error && typeof error.message === 'string' ? error.message : '',
      at: Date.now(), count: (lastSetupFailure?.count ?? 0) + 1 };
    try {
      const st = fs.lstatSync(profile);
      if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== process.getuid?.() || st.mode & 0o077 || fs.realpathSync(profile) !== profile) return;
      const reason = error instanceof TypeError ? 'type' : error instanceof SyntaxError ? 'syntax' : 'unavailable';
      const message = error instanceof Error && typeof error.message === 'string' ? error.message : '';
      const nativeFailure = error instanceof Error ? Object.getOwnPropertyDescriptor(error,'nativeFailure')?.value : undefined;
      const native = nativeFailure && typeof nativeFailure === 'object' &&
        ['admission','vendor-policy','chrome','codex','computer-tools','microphone'].includes(nativeFailure.phase) &&
        ['admission','vendor-policy','chrome','codex','helper-signature','public-assets','permission-grants','first-login','browser-policy','capture-consent','microphone'].includes(nativeFailure.step) &&
        (nativeFailure.command === null || ['python3','bash','sh','codesign','spctl','curl','hdiutil','ditto','xattr','PlistBuddy'].includes(nativeFailure.command)) &&
        (nativeFailure.status === null || Number.isInteger(nativeFailure.status) && nativeFailure.status >= 0 && nativeFailure.status <= 255) &&
        typeof nativeFailure.timedOut === 'boolean' ? {
          phase:nativeFailure.phase,step:nativeFailure.step,command:nativeFailure.command,status:nativeFailure.status,timedOut:nativeFailure.timedOut,
        } : undefined;
      const commandFailure = error instanceof Error ? Object.getOwnPropertyDescriptor(error,'guestCommandFailure')?.value : undefined;
      const command = commandFailure && typeof commandFailure === 'object' &&
        ['command','keepawake','prepare-install','install'].includes(commandFailure.phase) &&
        (commandFailure.status === null || Number.isInteger(commandFailure.status) && commandFailure.status >= 0 && commandFailure.status <= 255) &&
        (commandFailure.signal === null || ['SIGTERM','SIGKILL','SIGABRT','SIGSEGV','SIGPIPE','SIGBUS','SIGHUP','SIGINT'].includes(commandFailure.signal)) &&
        typeof commandFailure.stderrSha256 === 'string' && /^[a-f0-9]{64}$/.test(commandFailure.stderrSha256) ? {
          phase:commandFailure.phase,status:commandFailure.status,signal:commandFailure.signal,stderrSha256:commandFailure.stderrSha256,
        } : undefined;
      const modelFailure=error instanceof Error?Object.getOwnPropertyDescriptor(error,'modelFailure')?.value:undefined;
      const model=modelFailure&&typeof modelFailure==='object'&&
        ['admission','owner','publisher','account','selection','health','configuration'].includes(modelFailure.phase)&&
        (modelFailure.status===null||Number.isInteger(modelFailure.status)&&modelFailure.status>=0&&modelFailure.status<=255)?{
          phase:modelFailure.phase,status:modelFailure.status,
          ...(modelFailure.phase==='publisher'&&isCustomerGuestPublisherFailureReason(modelFailure.reason)?{reason:modelFailure.reason}:{}),
        }:undefined;
      const configuration=customerGuestConfigurationFailure(error instanceof Error?Object.getOwnPropertyDescriptor(error,'configurationFailure')?.value:undefined);
      const value = {kind:'aglit-guest-setup-failed-v1',stage,reason,messageSha256:createHash('sha256').update(message).digest('hex'),...(native?{native}: {}),...(command?{command}: {}),...(model?{model}: {}),...(configuration?{configuration}: {})};
      fs.writeFileSync(path.join(profile,'guest-setup-failure-'+randomUUID()+'.json'),JSON.stringify(value),{flag:'wx',mode:0o600});
    } catch { /* Diagnostics never replace the original setup failure. */ }
  };
  const principal = createCustomerLocalOsOwner(profile, assertRuntime);
  const configuration = customerLocalSetupStorage(deps.storage, principal);
  const providerCopies = customerProviderCopyState(deps.storage);
  const assertScope = async (owner: CustomerLocalOsPrincipal) => {
    if (!sameLocalOsSession(owner, await principal())) throw new Error('Native setup ownership changed');
  };
  const completionNamespace = 'customer-local-os-setup-v1';
  const completionKey = (enrollment: Readonly<NativeCustomerGuestEnrollment>) => 'setup-complete:' + enrollment.options.vmId;
  const readCompletedConfiguration = async (enrollment: Readonly<NativeCustomerGuestEnrollment>): Promise<CustomerLocalNativeSetupComplete | null> => {
    await assertScope(enrollment.owner);
    const value = await deps.storage.get(completionNamespace, completionKey(enrollment));
    await assertScope(enrollment.owner);
    if (value == null) return null;
    const receipt = parseCustomerLocalNativeSetupComplete(value), owner = enrollment.owner;
    if (receipt.uid !== owner.uid || receipt.installationId !== owner.installationId || receipt.hostBinding !== owner.hostBinding ||
        receipt.vmId !== enrollment.options.vmId || receipt.enrollmentRevision !== enrollment.revision)
      throw Error('Mini computer enrollment receipt does not match its original identity');
    await assertScope(owner);
    return receipt;
  };
  const recordModelAccount = (view: CustomerModelAccountView) => {
    modelAccounts = [...modelAccounts.filter(account => account.provider !== view.provider), view];
    detectedAccounts = [...detectedAccounts.filter(account => account.provider !== view.provider), {
      provider: view.provider, status: view.status === 'connected' && view.models.length ? 'available' :
        view.status === 'sign-in-required' ? 'missing' : 'unavailable', source: 'protected-local-login',
    }];
  };
  const assertHostProviderSession = async (owner: CustomerLocalOsPrincipal, provider: CustomerLocalProvider,
    assertLive: () => Promise<unknown>) => {
    await assertScope(owner); await assertLive();
    const current = await custody.current();
    if (await providerCopies.state(owner, current.vmId, provider) !== 'not-copied')
      throw Error('The mini computer keeps its existing provider session');
    const account = deps.accounts.listExisting(owner.installationId).find(value => value.provider === provider);
    if (!account || !await providerCopies.ownsHostSession(owner, provider, account.id))
      throw Error('Connect the provider with OAuth before continuing');
    return account;
  };
  const hostProviderModels = async (owner: CustomerLocalOsPrincipal, provider: CustomerLocalProvider,
    signal: AbortSignal, assertLive: () => Promise<unknown>) => {
    const live = async () => { await assertHostProviderSession(owner, provider, assertLive); };
    await live();
    try {
      return await (provider === 'codex' ? deps.accounts.codexModels(owner, signal, live) :
        deps.accounts.oauthAccount(owner, provider, 'refresh', signal, live));
    } catch (error) {
      await live();
      recordModelAccount({ provider, status: 'unavailable', models: [] });
      throw error;
    }
  };
  const checkSelectedAccounts = async (owner: CustomerLocalOsPrincipal, draft: CustomerLocalDraft,
    signal: AbortSignal, assertLive: () => Promise<unknown>, vmId?: string) => {
    for (const provider of draft.providers) {
      // A copied session belongs to the guest, including token rotation. The
      // guest model admission below verifies the saved choice on every start.
      if (vmId && await providerCopies.state(owner, vmId, provider) !== 'not-copied') continue;
      const view = await hostProviderModels(owner, provider, signal, assertLive);
      await assertLive(); recordModelAccount(view);
      if (view.status !== 'connected' || !view.models.length ||
          (draft.primaryProvider === provider && !view.models.some(model => model.id === draft.model)))
        throw new Error('Choose an available model from your connected account');
    }
  };
  let bootstrapPhase: string | undefined;
  const custodyDependencies:CustomerMacGuestCustodyDependencies = {
    storage: deps.storage, profile, qualificationConsent,
    appBundle: path.resolve(process.resourcesPath, '..', '..'), localPrincipal: principal, assertRuntime,
    startLocalBootstrap: async (enrollment, sshArgs, destination, signal) => {
      let stage: 'owner' | 'accounts' | 'prerequisites' | 'model-handoff' = 'owner';
      const progress=(phase:string)=>{if(deps.sourceDevelopment)console.info(JSON.stringify({kind:'aglit-host-development-setup-phase-v1',phase}));};
      try {
      progress('owner');
      const owner = await principal();
      await assertScope(enrollment.owner);
      const storedCompletion = await readCompletedConfiguration(enrollment);
      let expectedCompletion = JSON.stringify(storedCompletion);
      const assertLive = async () => {
        await assertScope(owner); await custody.assertLive(enrollment);
        if (JSON.stringify(await readCompletedConfiguration(enrollment)) !== expectedCompletion)
          throw Error('Mini computer enrollment receipt does not match its original identity');
      };
      progress('existing-guest-configuration');
      const adoptedEmployeeId = storedCompletion ? null : await readCustomerGuestCompletedConfiguration({ enrollment, sshArgs, destination, signal, assertLive });
      const completed = storedCompletion ?? (adoptedEmployeeId ? { employeeId: adoptedEmployeeId } : null);
      const initialSetup=customerHostStartupAction(completed?{state:'configured',employeeId:completed.employeeId}:{state:'new'})==='setup';
      bootstrapPhase = completed ? 'Connecting your mini computer…' : undefined;
      if (initialSetup) await installCustomerGuestLocalOwner({ enrollment, sshArgs, destination, signal, assertLive });
      progress('phone-bridge');
      await provisionCustomerGuestPhoneBridge({ enrollment, sshArgs, destination, signal, assertLive });
      progress('saved-ai-choices');
      const setup = await configuration.readReady();
      if (initialSetup) await checkSelectedAccounts(owner, setup, signal, assertLive, enrollment.options.vmId);
      const window = deps.window();
      if (!window || window.isDestroyed()) throw new Error('Open local setup to finish installation');
      if (!setup.primaryProvider || !setup.model) throw new Error('Save your AI choices before finishing setup');
      const savedSetup = JSON.stringify(setup);
      const assertSavedSetup = async () => {
        await assertLive();
        if (signal.aborted || window.isDestroyed()) throw new Error('Mini computer setup cancelled');
        if (JSON.stringify(await configuration.readReady()) !== savedSetup) throw new Error('Saved mini computer choices changed');
        await assertLive();
      };
      await assertSavedSetup();
      stage = 'accounts';
      progress('account-handoff');
      const copiedAccounts = new Map<CustomerLocalProvider, string>();
      const pendingProviders: CustomerLocalProvider[] = [];
      // Grok remains the selected model account; native browser control uses
      // the independent ChatGPT session authorized by activation. Transfer it
      // through the same durable custody receipt, even when it is not an AI choice.
      const transferProviders: readonly CustomerLocalProvider[] = setup.primaryProvider === 'grok'
        ? [...new Set<CustomerLocalProvider>([...setup.providers, 'codex'])] : setup.providers;
      for (const provider of transferProviders) {
        const state = await providerCopies.state(owner, enrollment.options.vmId, provider);
        const accountId = state === 'ready' ? await providerCopies.readyAccountId(owner, enrollment.options.vmId, provider) : null;
        if (accountId) copiedAccounts.set(provider, accountId); else pendingProviders.push(provider);
      }
      if (completed && pendingProviders.length)
        throw Error('The original provider session handoff is uncertain; its guest login was preserved');
      if (pendingProviders.length) {
        // Provider sign-in and the saved setup choices authorize this initial
        // handoff to the enrolled mini computer; continue without another prompt.
        await assertSavedSetup();
        const selected = [];
        for (const provider of pendingProviders) {
          const copyingId = await providerCopies.copyingAccountId(owner, enrollment.options.vmId, provider);
          if (copyingId) {
            // Retry only this app's recorded fresh session, without refresh.
            // The guest's O_EXCL/seeding receipt enforces exact original bytes.
            const account = deps.accounts.listExisting(owner.installationId).find(value => value.provider === provider && value.id === copyingId);
            if (!account || !await providerCopies.ownsHostSession(owner, provider, copyingId))
              throw Error('The original provider session handoff is uncertain; its guest login was preserved');
            selected.push({ provider, accountId: copyingId });
          } else {
            const account = await assertHostProviderSession(owner, provider, assertLive);
            selected.push({ provider, accountId: account.id });
          }
        }
        // A durable uncertain handoff disables host refresh before any guest
        // credential write. A retry never overwrites a guest-owned session.
        await assertSavedSetup();
        for (const account of selected)
          await providerCopies.record(owner, enrollment.options.vmId, account.provider, account.accountId, 'copying');
        await assertLive();
        try {
          await copyCustomerGuestAccounts({ principal: owner, options: enrollment.options,
            guestIp: destination.slice(destination.indexOf('@') + 1), accounts: selected,
            credential: (accountId, provider) => deps.accounts.credential(owner.installationId, accountId, provider), assertLive, signal });
        } catch { throw Error('The original provider session handoff is uncertain; its guest login was preserved'); }
        await assertLive();
        for (const account of selected) {
          await providerCopies.record(owner, enrollment.options.vmId, account.provider, account.accountId, 'ready');
          copiedAccounts.set(account.provider, account.accountId);
        }
      }
      const copiedAccountId = copiedAccounts.get('codex');
      if (setup.primaryProvider === 'grok' && !copiedAccountId) throw new Error('Browser account handoff unavailable');
      stage = 'prerequisites';
      progress('native-prerequisites');
      const native = !initialSetup ? { guidedSteps: [] } : await bootstrapCustomerGuestNative({ enrollment,
        privateIp: destination.slice(destination.indexOf('@') + 1), assertLive, signal,
        progress: phase => { bootstrapPhase = customerNativeBootstrapPhaseLabel(phase); },
        // The saved first-party setup chooses this fixed guest bootstrap. Genuine
        // OS permission dialogs and all installer/native receipt checks remain.
        assertConsent: assertSavedSetup });
      await assertSavedSetup();
      // Native setup may have restarted the guest to activate login or audio.
      // That clears launchd jobs bootstrapped from our private runtime.plist.
      // Re-admit and resume the original Desktop before querying its broker;
      // Completed reconnect already resumes it through native custody without
      // replaying tool setup.
      if(initialSetup){
        bootstrapPhase='Starting your mini computer apps…';
        // A sealed source session owns its original Dev supervisor. Rejoin its
        // actual readiness after a possible native reboot; resuming the packaged
        // job here would create a competing launchd owner in the same profile.
        if(getMacDevelopmentSourceCapability()&&deps.sourceDevelopment)
          await deps.sourceDevelopment.start(enrollment,sshArgs,destination,signal);
        else await resumeCustomerGuestApp(enrollment.options.vmId,enrollment.artifact,enrollment.publisherTeamId,
          sshArgs,destination,assertLive,signal,enrollment.options.guestApiPort);
      }
      await assertSavedSetup();
      for (const [provider, accountId] of copiedAccounts)
        if (await providerCopies.readyAccountId(owner, enrollment.options.vmId, provider) !== accountId) throw new Error('Original provider handoff changed');
      stage = 'model-handoff';
      progress('model-selection');
      if (!completed) bootstrapPhase = 'Connecting your AI…';
      if (signal.aborted) throw new Error('Native setup cancelled');
      if (native.guidedSteps.length > 10 || native.guidedSteps.some(step => typeof step !== 'string' || !step.trim() || step.length > 1000))
        throw new Error('Native setup guidance unavailable');
      nativeGuidance.set(enrollment.options.vmId, Object.freeze([...native.guidedSteps]));
      // A ready guest keeps its original account, including normal token refresh.
      // The native model selector verifies the guest receipt and private login;
      // host vault contents never replace them during reconnect.
      const selectedAccountId = copiedAccounts.get(setup.primaryProvider);
      if (!selectedAccountId) throw new Error('Selected AI account unavailable');
      const transport = await deps.guestModels({ enrollment, sshArgs, destination, signal, assertLive,
        assertOwner: () => assertScope(owner), provider: setup.primaryProvider, selectedAccountId,
        ...(copiedAccountId ? {browserAccountId: copiedAccountId} : {}), ...(completed ? {existingEmployeeId: completed.employeeId} : {}),
        employeeName: setup.employeeName, systemPrompt: setup.systemPrompt, model: setup.model });
      const validation = { enrollment,observation:async(since:number,producerSourceCommit:string,viewer?:object)=>readCustomerMacDownloadObservation({sshArgs,destination,signal,assertLive},
        {owner:{kind:'customer-local-guest-owner-v1',installationId:owner.installationId,hostBinding:owner.hostBinding,vmId:enrollment.options.vmId,enrollmentRevision:enrollment.revision},provider:setup.primaryProvider,model:setup.model,employeeName:setup.employeeName,systemPrompt:setup.systemPrompt,...(enrollment.artifact.cliBootstrap?{}:{baseline:{sourceCommit:installedCustomerGuestBaseline().sourceCommit,fingerprint:installedCustomerGuestBaseline().baselineFingerprint}}),producerSourceCommit,since,...(viewer?{viewer}:{})}),
        request: (action: 'start' | 'status') => requestCustomerGuestNativeValidation({
        sshArgs, destination, installationId: owner.installationId, signal, assertLive,
      }, action) };
      // A vendor installation never stands in for accepted native browser proof.
      return { close: async () => {
        if (nativeValidation.get(enrollment.options.vmId) === validation)
          nativeValidation.delete(enrollment.options.vmId);
        await transport.close();
      }, configuration: transport.configuration.then(async result => {
        await assertSavedSetup();
        if (signal.aborted) throw new Error('Native setup cancelled');
        if (!storedCompletion) {
          if (completed && result.employeeId !== completed.employeeId)
            throw Error('Mini computer enrollment receipt does not match its original identity');
          const receipt = parseCustomerLocalNativeSetupComplete({ kind: 'customer-local-native-setup-complete-v1',
            uid: owner.uid, installationId: owner.installationId, hostBinding: owner.hostBinding,
            vmId: enrollment.options.vmId, enrollmentRevision: enrollment.revision, employeeId: result.employeeId });
          await assertLive();
          await deps.storage.put(completionNamespace, completionKey(enrollment), receipt);
          expectedCompletion = JSON.stringify(receipt);
          await assertSavedSetup();
        } else if (!completed || result.employeeId !== completed.employeeId) {
          throw Error('Mini computer enrollment receipt does not match its original identity');
        }
        nativeValidation.set(enrollment.options.vmId, validation);
        lastSetupFailure = undefined;
        return { ...result, readiness: 'installed' as const };
      }).catch(error => { recordBootstrapFailure('model-configuration',error); throw error; }) };
      } catch (error) { recordBootstrapFailure(stage,error); throw error; }
    },
  };
  const custody = deps.macStoreRuntime ? new CustomerMacStoreCustody({...custodyDependencies,sourceDevelopment:deps.sourceDevelopment,
    configurationComplete: async enrollment => Boolean(await readCompletedConfiguration(enrollment)),
    configurationReady:async()=>{try{await configuration.readReady();return true}catch{return false}}},deps.macStoreRuntime) : new CustomerMacGuestCustody(custodyDependencies);
  const legacyCustody=()=>{if(!(custody instanceof CustomerMacGuestCustody))throw Error('App Store updates are managed by the App Store');return custody};
  const authority = new NativeCustomerMacGuestAuthority(custody);
  const vmControls: CustomerNativeVmControls = {
    ...(custody instanceof CustomerMacStoreCustody?{physicalCapacity:()=>custody.physicalCapacity()}:{}),
    async owner() {
      assertRuntime();
      const current = await custody.current();
      if (current.state !== 'enrolled' || !current.vmId) throw Error('Existing enrolled native guest required');
      const enrollment = await custody.resolve(current.vmId);
      return { installationId: enrollment.owner.installationId, hostBinding: enrollment.owner.hostBinding,
        vmId: enrollment.options.vmId, enrollmentRevision: enrollment.revision };
    },
    async state() {
      assertRuntime();
      const current = await custody.current(), resources = await custody.readResources();
      const busy = custody instanceof CustomerMacStoreCustody&&custody.diskOperationPending || configurationSaving || vmOperationPending || active.size > 0 || hostUpdatePreparing || deps.active?.() === false;
      const enrolled = current.state === 'enrolled';
      const runtime = deps.status();
      const live = runtime.state === 'ready' && runtime.vmId === current.vmId;
      let disk;
      if(custody instanceof CustomerMacStoreCustody){try{disk=await custody.diskState();if(busy)disk={...disk,canResize:false};}catch{/* Missing native disk capability stays unavailable. */}}
      return { ...(disk?{disk}:{}), state: busy ? 'starting' : resources.stopped ? 'stopped' : live ? 'running' : 'unavailable',
        canStart: false,
        canStop: !busy && enrolled && !resources.stopped && live,
        // Existing Mac custody explicitly defers native restart recovery. Never bypass it with bare Tart commands.
        canRestart: false };
    },
    async resizeDisk(diskGB,requestId) {
      const state=await vmControls.state();
      if(!state.disk?.canResize||!(custody instanceof CustomerMacStoreCustody)||configurationSaving||vmOperationPending||active.size||hostUpdatePreparing||deps.active?.()===false)throw Error('Original mini computer resize unavailable');
      vmOperationPending=true;
      try{return await custody.queueDiskGrowth(diskGB,requestId)}finally{vmOperationPending=false}
    },
    async execute(command, expiresAt) {
      if (command !== 'stop') throw Error('Mac existing-guest start and restart recovery is unavailable');
      const state = await vmControls.state();
      if (!state.canStop) throw Error('Original native VM control unavailable');
      if (configurationSaving || vmOperationPending || active.size || hostUpdatePreparing || deps.active?.() === false)
        throw Error('Finish the original native operation first');
      if (expiresAt !== undefined && Date.now() >= expiresAt) throw Error('Native VM control intent expired');
      vmOperationPending = true;
      try {
        await deps.stopGuest();
        if (!(await custody.readResources()).stopped) throw Error('Original VM shutdown remains unconfirmed');
      } finally { vmOperationPending = false; }
    },
  };
  const handleRequest = async (event: Electron.IpcMainInvokeEvent, request: unknown) => {
    const window = deps.window();
    const action = request && typeof request === 'object' ? (request as Record<string, unknown>).action : undefined;
    if (!window || window.isDestroyed() || event.sender !== window.webContents ||
        event.senderFrame !== event.sender.mainFrame || !isEntry(event.senderFrame.url, action) ||
        !isEntry(event.sender.getURL(), action))
      throw new Error('Customer setup requires its own local window');
    if(action!=='state'&&(qualificationOperation||await deps.qualification?.()))throw Error('Original public qualification owns setup');
    try { return await executeRequest(request); }
    catch (error) { if (action === 'activate-vm') recordBootstrapFailure('activation',error); throw error; }
  };
  // Source-held native composition shares the exact validated action branches;
  // it never manufactures an IPC event or relaxes the renderer's frame checks.
  const executeRequest = async (request:unknown, qualification?:CustomerDownloadQualification) => {
    const window=deps.window();
    if(!window||window.isDestroyed()||!request||typeof request!=='object'||Array.isArray(request))throw Error('Customer setup requires its own local window');
    const fields = request as Record<string, unknown>;
    if (Object.keys(fields).some(key => !customerSetupRequestSchema.fields.includes(key as 'action' | 'input')) ||
        !customerSetupRequestSchema.actions.some(action => action === fields.action) ||
        (!['resize-vm-disk', 'save', 'save-resources', 'enroll-vm', 'connect-provider', 'oauth-provider', 'create-vm', 'open-setup-terms'].includes(fields.action as string) && fields.input !== undefined))
      throw new Error('Invalid customer setup request');
    const selectedTerms=async()=>{const current=await custody.current();return current.imageDigest?
      computerSetupTermsForImage(setupPlatform,current.imageDigest,current.tartVersion):computerSetupTerms[setupPlatform]};
    const terms=fields.action==='create-vm'||fields.action==='open-setup-terms'?await selectedTerms():undefined;
    const creation = fields.action === 'create-vm' ? parseComputerSetupInput(fields.input, setupPlatform,terms) : undefined;
    const termUrl = fields.action === 'open-setup-terms' ? computerSetupTermUrl(fields.input, setupPlatform,terms) : undefined;
    if (fields.action === 'save') parseCustomerLocalDraft(fields.input);
    if (fields.action === 'oauth-provider') parseCustomerOAuthAccountRequest(fields.input);
    if (fields.action === 'connect-provider' && (!fields.input || typeof fields.input !== 'object' || Array.isArray(fields.input) ||
        Object.keys(fields.input).sort().join(',') !== customerLocalProviderConnectionSchema.required.join(',') ||
        !customerLocalProviders.some(provider => provider === (fields.input as Record<string, unknown>).provider) ||
        !customerLocalProviderConnectionSchema.properties.source.enum.some(source=>source===(fields.input as Record<string, unknown>).source)))
      throw new Error('Invalid Codex sign-in request');
    const resize = fields.action==='resize-vm-disk'?parseCustomerVmDiskResize(fields.input):fields.action==='save-resources'&&fields.input&&typeof fields.input==='object'&&(fields.input as Record<string,unknown>).operation==='resize_disk'?parseCustomerVmDiskResizeResourceWrite(fields.input):undefined;
    if (fields.action === 'save-resources'&&!resize) parseCustomerVmResources(fields.input, customerVmResourceLimits(os.cpus().length, os.totalmem()));
    if (fields.action === 'enroll-vm' && (!fields.input || typeof fields.input !== 'object' || Array.isArray(fields.input) ||
        Object.keys(fields.input).join(',') !== 'sshUser' ||
        typeof (fields.input as Record<string, unknown>).sshUser !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test((fields.input as { sshUser: string }).sshUser)))
      throw new Error('Enter the username created inside your mini computer');
    if((deps.active?.()===false||hostUpdatePreparing)&&!['state','read-resources','read-vm-control'].includes(fields.action as string))throw Error('Original Host update is pending');
    const scope = await principal();
    const assertOwner = async () => {
      if(qualification){if(await deps.qualification?.()!==qualification)throw Error('Original native qualification changed');await qualification.assert();}
      if (window.isDestroyed() || window.webContents.isDestroyed() || !qualification&&!isEntry(window.webContents.getURL(), fields.action))
        throw new Error('Customer setup window closed');
      await assertScope(scope);
    };
    await assertOwner();
    if (fields.action === 'read-resources') { await assertOwner(); return custody.readResources(); }
    if (resize) { await assertOwner();await vmControls.resizeDisk!(resize.disk_gb,randomUUID());await assertOwner();return vmControls.state(); }
    if (fields.action === 'read-vm-control') { await assertOwner(); return vmControls.state(); }
    if (fields.action === 'start-vm' || fields.action === 'restart-vm') {
      await assertOwner();
      await vmControls.execute(fields.action === 'start-vm' ? 'start' : 'restart');
      await assertOwner(); return vmControls.state();
    }
    if (fields.action === 'save-resources' || fields.action === 'stop-for-resources') {
      await assertOwner();
      throw new Error('Mac VM resource changes require native restart recovery');
    }
    if (fields.action === 'state') {
      const saved = await configuration.readStatus();
      const draft = saved?.draft ?? null;
      let current = await custody.current();
      let validation = current.vmId ? nativeValidation.get(current.vmId) : undefined;
      let result: CustomerLocalNativeValidation | undefined;
      if (validation) {
        try { result = await validation.request('status'); }
        catch { result = { state: 'revoked', reason: 'owner-or-invocation-changed' }; }
      }
      const platform = await inspectCustomerHostPlatform(deps.macStoreRuntime);
      current = await custody.current();
      const providerAccountCopies: Partial<Record<CustomerLocalProvider, 'not-copied' | 'copying' | 'ready'>> = {};
      for (const provider of customerMacLocalProviders) providerAccountCopies[provider] = await providerCopies.state(scope, current.vmId, provider);
      const codexAccountCopy = providerAccountCopies.codex;
      let setupComplete = false;
      if (current.state === 'enrolled' && current.vmId) {
        const completed = await deps.storage.get(completionNamespace, 'setup-complete:' + current.vmId);
        if (completed != null) {
          const receipt = parseCustomerLocalNativeSetupComplete(completed);
          setupComplete = receipt.uid === scope.uid && receipt.installationId === scope.installationId &&
            receipt.hostBinding === scope.hostBinding && receipt.vmId === current.vmId;
        }
        const latest = await custody.current();
        setupComplete &&= latest.state === 'enrolled' && latest.vmId === current.vmId;
      }
      await assertOwner();
      if (!current.vmId || nativeValidation.get(current.vmId) !== validation ||
          deps.status().vmId !== current.vmId || deps.status().state === 'stopped') validation = undefined;
      if (validation && result) validation.status = result;
      const runtime = deps.status();
      if (runtime.state === 'error' && typeof runtime.error === 'string') {
        const fingerprint = createHash('sha256').update(runtime.error).digest('hex');
        if (fingerprint !== observedRuntimeFailure) { recordBootstrapFailure('runtime-state',new Error(runtime.error)); observedRuntimeFailure = fingerprint; }
      }
      const vm = { ...current, runtime, codexAccountCopy, providerAccountCopies, setupComplete,
        ...(bootstrapPhase && deps.status().state === 'starting' ? { phase: bootstrapPhase } : {}),
        ...(current.vmId && nativeGuidance.has(current.vmId) ? { guidedSteps: nativeGuidance.get(current.vmId) } : {}),
        ...(validation?.status ? { nativeValidation: validation.status } : {}),
        ...(lastSetupFailure ? { lastSetupFailure } : {}) };
      return { localSetupAvailable: true, configurationAvailable: true, hostFreeGB: await readHostFreeGB(profile), requiresConfigurationSave: saved?.requiresSave ?? false,
        detectedAccounts, modelAccounts, draft, vm, platform,setupTerms:current.imageDigest?
          computerSetupTermsForImage(setupPlatform,current.imageDigest,current.tartVersion):computerSetupTerms[setupPlatform] };
    }
    if (fields.action === 'detect-accounts') {
      if (configurationSaving || vmOperationPending || active.size) throw Error('Finish the current setup step first');
      const controller = new AbortController(); active.add(controller);
      const abort = () => controller.abort(); window.webContents.once('destroyed', abort);
      try {
        // Only sessions created by Aglit's native OAuth may be refreshed. Old
        // imported/unknown vault entries are preserved without being adopted.
        detectedAccounts = customerMacLocalProviders.map(provider => ({ provider, status: 'missing' }));
        modelAccounts = [];
        const current = await custody.current(), saved = await configuration.read();
        const accounts = deps.accounts.listExisting(scope.installationId);
        for (const provider of customerMacLocalProviders) {
          const state = await providerCopies.state(scope, current.vmId, provider);
          const account = accounts.find(value => value.provider === provider);
          if (state !== 'not-copied') {
            const id = state === 'ready' ? await providerCopies.readyAccountId(scope, current.vmId!, provider) :
              await providerCopies.copyingAccountId(scope, current.vmId!, provider);
            // Presentation only. Fresh guest model admission verifies the saved
            // selection; a host catalog never authorizes guest execution.
            const models = [...new Set([...(account?.id === id ? account.models : []),
              ...(saved?.primaryProvider === provider && saved.model ? [saved.model] : [])])];
            recordModelAccount({ provider, status: models.length ? 'connected' : 'unavailable',
              ...(id ? {accountId:id} : {}), models: models.map(id => ({id,name:id})),
              defaultModel: saved?.primaryProvider === provider ? saved.model : models[0] ?? null });
            continue;
          }
          if (!account || !await providerCopies.ownsHostSession(scope, provider, account.id)) continue;
          recordModelAccount({ provider, status: 'unavailable', models: [] });
          try { recordModelAccount(await hostProviderModels(scope, provider, controller.signal, assertOwner)); }
          catch { await assertOwner(); controller.signal.throwIfAborted(); }
        }
        await assertOwner(); return { success: true };
      } finally { window.webContents.removeListener('destroyed', abort); active.delete(controller); }
    }
    if (fields.action === 'oauth-provider') {
      const input = parseCustomerOAuthAccountRequest(fields.input);
      await assertOwner();
      if (configurationSaving || vmOperationPending || active.size) throw new Error('Finish the current setup step first');
      const controller = new AbortController(); active.add(controller);
      const abort = () => controller.abort(); window.webContents.once('destroyed', abort);
      const assertBeforeHandoff = async () => {
        await assertOwner();
        if (await providerCopies.state(scope, (await custody.current()).vmId, input.provider) !== 'not-copied')
          throw Error('The mini computer keeps its existing provider session');
      };
      try {
        await assertBeforeHandoff();
        recordModelAccount({ provider: input.provider, status: 'unavailable', models: [] });
        const result = input.mode === 'refresh' ? await hostProviderModels(scope, input.provider, controller.signal, assertOwner) :
          await deps.accounts.oauthAccount(scope, input.provider, 'connect', controller.signal,
            async owner => { await assertScope(owner); await assertBeforeHandoff(); });
        await assertBeforeHandoff();
        if (input.mode === 'connect' && result.status === 'connected' && 'accountId' in result && result.accountId)
          await providerCopies.recordHostSession(scope, input.provider, result.accountId);
        recordModelAccount(result); return result;
      } finally { window.webContents.removeListener('destroyed', abort); active.delete(controller); }
    }
    if (fields.action === 'connect-provider') {
      if (configurationSaving || vmOperationPending || active.size || deps.status().state !== 'stopped')
        throw new Error('Stop setup before signing in to Codex');
      vmOperationPending = true;
      const controller = new AbortController(); active.add(controller);
      const abort = () => controller.abort(); window.webContents.once('destroyed', abort);
      try {
        const current = await custody.current();
        const assertBeforeCopy = async () => {
          await assertOwner();
          if (await providerCopies.state(scope, current.vmId, 'codex') !== 'not-copied')
            throw new Error('The mini computer keeps its existing provider session');
        };
        await assertBeforeCopy();
        controller.signal.throwIfAborted();
        const account = await deps.accounts.signInCodex(scope, controller.signal, async owner => { await assertScope(owner); await assertBeforeCopy(); });
        await assertBeforeCopy(); await providerCopies.recordHostSession(scope, 'codex', account.id);
        await assertOwner();
        recordModelAccount(await hostProviderModels(scope, 'codex', controller.signal, assertOwner));
        return { success: true };
      } finally { window.webContents.removeListener('destroyed', abort); active.delete(controller); vmOperationPending = false; }
    }
    if (fields.action === 'open-devices') {
      await deps.openProduct();
      return { success: true };
    }
    if (fields.action === 'check-native-setup') {
      if (configurationSaving || vmOperationPending) throw new Error('Finish the current setup step first');
      const current = await custody.current();
      const validation = current.vmId ? nativeValidation.get(current.vmId) : undefined;
      await assertOwner();
      if (current.state !== 'enrolled' || !current.configuration?.employeeId || !validation)
        throw new Error('Start your AI inside the connected mini computer first');
      const result = await validation.request('start');
      const latest = await custody.current();
      await assertOwner();
      if (latest.vmId !== current.vmId || nativeValidation.get(current.vmId!) !== validation ||
          deps.status().vmId !== current.vmId || deps.status().state === 'stopped')
        throw new Error('Mini computer setup changed during validation');
      validation.status = result;
      return { success: true };
    }
    if (fields.action === 'open-setup-terms') { await assertOwner(); await shell.openExternal(termUrl!); return { opened: true }; }
    if (fields.action === 'choose-downloaded-factory') {
      if (process.platform !== 'darwin' || configurationSaving || vmOperationPending || active.size || deps.status().state !== 'stopped')
        throw new Error('Finish the current setup step before choosing a download');
      vmOperationPending = true;
      try { const result = await custody.chooseDownloadedFactory(window); await assertOwner(); return result; }
      finally { vmOperationPending = false; }
    }
    if (fields.action === 'create-vm') {
      if (configurationSaving || vmOperationPending || deps.status().state !== 'stopped')
        throw new Error('Finish the current setup step first');
      const platform = await inspectCustomerHostPlatform(deps.macStoreRuntime);
      if (!platform.supported || platform.os !== 'mac') throw new Error('Mini computer setup is unavailable on this system');
      vmOperationPending = true;
      try { if((await selectedTerms()).version!==creation!.termsVersion)throw Error('Original mini computer setup terms changed');
        const result = await custody.create(creation!.resources); await assertOwner(); return result; }
      finally { vmOperationPending = false; }
    }
    if (fields.action === 'vm-instructions') return custody.setupInstructions();
    if (fields.action === 'open-vm-setup') {
      if (configurationSaving || vmOperationPending)
        throw new Error('Finish the current VM operation before opening its window');
      if (deps.status().state !== 'stopped') {
        const current = await custody.current();
        const runtime = deps.status();
        await assertOwner();
        if (!current.vmId || current.state !== 'enrolled' || runtime.vmId !== current.vmId ||
            !deps.focusGuestWindow || !(await deps.focusGuestWindow()))
          throw new Error('Active mini computer window unavailable; stop setup and try again');
        await assertOwner();
        return { vmId: current.vmId };
      }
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
      if (configurationSaving || vmOperationPending || active.size) throw new Error('Wait for the current VM operation to finish');
      // Reject an incomplete legacy draft before starting the VM or installing apps.
      await configuration.readReady();
      vmOperationPending = true;
      const controller = new AbortController(); active.add(controller);
      const abort = () => controller.abort(); window.webContents.once('destroyed', abort);
      try {
        const current = await custody.current();
        if (!current.vmId) throw Error('Original native computer required');
        const assertComputer = async (id: string) => {
          await assertOwner(); controller.signal.throwIfAborted();
          if ((await custody.current()).vmId !== id) throw Error('Original mini computer changed');
          controller.signal.throwIfAborted();
        };
        return await bootstrapCustomerHostComputer({
          getStartupCheckpoint:async id=>{
            await assertComputer(id);
            const value=await deps.storage.get(completionNamespace,'setup-complete:'+id);
            await assertComputer(id);
            if(value==null)return customerHostUnfinishedSetupCheckpoint(current.configuration);
            const receipt=parseCustomerLocalNativeSetupComplete(value);
            if(receipt.uid!==scope.uid||receipt.installationId!==scope.installationId||receipt.hostBinding!==scope.hostBinding||receipt.vmId!==id)
              throw Error('Mini computer enrollment receipt does not match its original identity');
            // Full native enrollment revision/account/health admission happens
            // again inside startGuest; this durable record grants no VM access.
            return{state:'configured' as const,employeeId:receipt.employeeId};
          },
          resumeComputer:async(id,signal)=>{await assertComputer(id);const options=await custody.options();signal.throwIfAborted();return deps.startGuest(options);},
          hasCodexLogin: async id => {
            await assertComputer(id);
            if (await providerCopies.state(scope, id, 'codex') !== 'not-copied') return true;
            const account = deps.accounts.listExisting(scope.installationId).find(account => account.provider === 'codex');
            return !!account && await providerCopies.ownsHostSession(scope, 'codex', account.id);
          },
          signInCodex: async (id, signal) => {
            const assertBeforeCopy = async () => {
              await assertComputer(id);
              if (await providerCopies.state(scope, id, 'codex') !== 'not-copied') throw Error('The mini computer keeps its existing provider session');
              controller.signal.throwIfAborted();
            };
            await assertBeforeCopy();
            const account = await deps.accounts.signInCodex(scope, signal, async owner => { await assertScope(owner); await assertBeforeCopy(); });
            await assertBeforeCopy(); await providerCopies.recordHostSession(scope, 'codex', account.id);
          },
          bootstrapComputer: async (id, signal) => { await assertComputer(id); const options = await custody.options(); signal.throwIfAborted(); return deps.startGuest(options); },
        }, current.vmId, controller.signal);
      } finally { window.webContents.removeListener('destroyed', abort); active.delete(controller); vmOperationPending = false; }
    }
    if (fields.action === 'stop-vm') {
      if(custody instanceof CustomerMacStoreCustody&&custody.diskOperationPending)throw Error('Wait for disk resizing to finish');
      for (const controller of active) controller.abort();
      let factoryStopped = false; let factoryFailed = false; let failure: unknown; let stopped: unknown;
      try { factoryStopped = await custody.cancelFactorySetup(); } catch (error) { factoryFailed = true; failure = error; }
      // The factory owns the exact VM child; the native controller owns its
      // runtime/tunnel/bootstrap. Join both before reporting Stop completed.
      try { stopped = await deps.stopGuest(); }
      catch (error) {
        if (factoryFailed) throw new AggregateError([failure, error], 'Original mini computer cleanup did not settle');
        throw error;
      }
      if (factoryFailed) throw failure;
      return factoryStopped ? { state: 'stopped' } : stopped;
    }
    if (fields.action === 'save') {
      if (configurationSaving || vmOperationPending || active.size || deps.status().state !== 'stopped')
        throw new Error('Stop setup before changing your AI accounts');
      configurationSaving = true;
      const controller = new AbortController(); active.add(controller);
      const abort = () => controller.abort(); window.webContents.once('destroyed', abort);
      try {
        await assertOwner();
        await checkSelectedAccounts(scope, parseCustomerLocalDraft(fields.input), controller.signal, assertOwner, (await custody.current()).vmId);
        const result = await configuration.save(fields.input); await assertOwner(); return result;
      } finally { window.webContents.removeListener('destroyed', abort); active.delete(controller); configurationSaving = false; }
    }
    throw new Error('Unsupported customer setup action');
  };
  if (deps.registerIpc !== false) ipcMain.handle('customer-first-party-setup', handleRequest);
  const assertFactoryUpdateIdle=(ownPrepare=false)=>{
    assertRuntime();if(custody instanceof CustomerMacStoreCustody&&custody.diskOperationPending||configurationSaving||vmOperationPending||active.size||hostUpdatePreparing&&!ownPrepare)throw Error('Finish the current setup step before updating Host');
  };
  const dispose = () => {
    closed = true;
    for (const controller of active) controller.abort();
    active.clear();
    nativeGuidance.clear();
    nativeValidation.clear();
    const disposed=custody.dispose();
    if (deps.registerIpc !== false) ipcMain.removeHandler('customer-first-party-setup');
    return Promise.resolve(disposed);
  };
  app.once('will-quit', dispose);
  return { principal, custody, authority, vmControls, dispose, handleRequest,
    async originalDevelopmentGuest():Promise<OriginalDesktopSourceGuest|undefined>{return custody instanceof CustomerMacStoreCustody?custody.originalDevelopmentGuest():undefined;},
    async invokeQualification(request:unknown){
      const qualification=await deps.qualification?.();
      if(!qualification||qualificationOperation)throw Error('Original idle public qualification required');
      await qualification.assert();
      const action=request&&typeof request==='object'?(request as Record<string,unknown>).action:undefined;
      if(!['state','detect-accounts','save','create-vm','activate-vm','check-native-setup'].includes(action as string))throw Error('Unsupported native qualification action');
      // The ordinary renderer can already be preparing the official image.
      // Reading its progress must not borrow or replace that operation's consent.
      if(action==='state')return executeRequest(request,qualification);
      if(qualificationOperation||configurationSaving||vmOperationPending||active.size)throw Error('Finish the current setup step before qualification');
      qualificationOperation=qualification;
      try{return await executeRequest(request,qualification);}finally{qualificationOperation=undefined;}
    },
    deleteComputer: custody instanceof CustomerMacStoreCustody ? async () => {
      assertFactoryUpdateIdle();
      await deps.stopGuest();
      await custody.deleteComputer();
      await deps.storage.put('customer-local-os-setup-v1', 'configuration', null);
    } : undefined,
    async describeComputer() { const current = await custody.current(), draft = await configuration.read();
      return { name: draft?.employeeName ?? 'New employee', vmId: current.vmId ?? null, controls: current.state === 'enrolled' ? await vmControls.state() :
        { state: 'unavailable' as const, canStart: false, canStop: false, canRestart: false } }; },
    assertSelectionIdle() { assertFactoryUpdateIdle(); if (['starting', 'recovering'].includes(deps.status().state)) throw Error('Finish connecting this mini computer first'); },
    assertCleanupOperationsIdle() { assertFactoryUpdateIdle(); },
    async standbyHostUpdate(requestId:string){const enrollment=await legacyCustody().standbyHostUpdate(requestId);await deps.startGuest(enrollment.options);return true;},
    async readWarmHostIdentity(){return legacyCustody().readWarmHostIdentity();},
    async prepareWarmHostUpdate(target:import('./customer-tart-lifetime').CustomerTartWarmTarget,assertAdmission:()=>Promise<void>){
      assertFactoryUpdateIdle();hostUpdatePreparing=true;let attempted=false;
      try{return await legacyCustody().prepareWarmHostUpdate(target,async()=>{assertFactoryUpdateIdle(true);await assertAdmission();assertFactoryUpdateIdle(true);attempted=true;});}
      catch(error){if(!attempted)hostUpdatePreparing=false;throw error;}
    },
    async commitWarmHostUpdate(candidatePid:number,proofSha256:string){await legacyCustody().commitWarmHostUpdate(candidatePid,proofSha256);},
    async assertWarmTransferred(requestId:string,candidatePid:number){const status=await legacyCustody().warmHostStatus();if(status.requestId!==requestId||status.candidatePid!==candidatePid||status.phase!=='active')throw Error('Original native warm transfer is not active');},
    async assertWarmHostUpdateSupported(){assertFactoryUpdateIdle();await legacyCustody().assertWarmHostUpdateSupported();},
    async continueHostUpdate(){const enrollment=await legacyCustody().continueHostUpdate();if(!enrollment)return false;await deps.startGuest(enrollment.options);return true;},
    async inspectFactoryHostUpdate(){assertFactoryUpdateIdle();const value=await legacyCustody().inspectHostUpdate();assertFactoryUpdateIdle();return value;},
    async prepareFactoryHostUpdate(target:{sourceCommit:string;version:string},assertAdmission:()=>Promise<void>){
      assertFactoryUpdateIdle();hostUpdatePreparing=true;let attempted=false;
      try{return await legacyCustody().prepareHostUpdate(target,async()=>{assertFactoryUpdateIdle(true);await assertAdmission();assertFactoryUpdateIdle(true);attempted=true;});}
      catch(error){if(!attempted)hostUpdatePreparing=false;throw error;}
    },
    async readDownloadObservation(since:number,producerSourceCommit:string,viewer?:object){
      assertRuntime();const draft=await configuration.read(),current=await custody.current();
      const held=current.vmId?nativeValidation.get(current.vmId):undefined;
      if(!draft?.primaryProvider||!draft.model||!held||deps.status().state!=='ready'||current.configuration?.employeeId===undefined)throw Error('Original configured customer runtime required');
      await custody.assertLive(held.enrollment);const result=await held.observation(since,producerSourceCommit,viewer);
      if(result.runtime.employeeId!==current.configuration.employeeId||nativeValidation.get(current.vmId!)!==held||acceptanceContract.canonical(draft)!==acceptanceContract.canonical(await configuration.read()))throw Error('Original customer configuration changed');
      const buildIdentity=result.buildIdentity;if(!buildIdentity||! /^[a-f0-9]{40}$/.test(buildIdentity.sourceCommit)||! /^[a-f0-9]{64}$/.test(buildIdentity.fingerprint))throw Error('Original observed guest build required');
      const provenance=held.enrollment.factoryProvenance,vendor=held.enrollment.vendorProvenance;
      const source=vendor?{setupSource:'official-vendor-image',vendorProvenance:vendor,bootstrapReceiptJson:await custody.readVendorDownloadBootstrap(held.enrollment)}:
        {factoryArchiveSha256:provenance?.archiveSha256??null,factoryCheckpointSha256:provenance?.checkpointSha256??null};
      if(nativeValidation.get(current.vmId!)!==held||acceptanceContract.canonical(draft)!==acceptanceContract.canonical(await configuration.read()))throw Error('Original customer configuration changed');
      return {configuration:{draftSha256:acceptanceContract.hash(acceptanceContract.canonical(draft)),nameSha256:acceptanceContract.hash(draft.employeeName),instructionsSha256:acceptanceContract.hash(draft.systemPrompt),provider:draft.primaryProvider,model:draft.model},
        guest:{vmId:held.enrollment.options.vmId,enrollmentSha256:acceptanceContract.hash(acceptanceContract.canonical({owner:{...held.enrollment.owner,nativeSessionId:null},hostEnrollmentId:held.enrollment.hostEnrollmentId,restoreId:held.enrollment.restoreId,revision:held.enrollment.revision,options:held.enrollment.options,artifact:held.enrollment.artifact,publisherTeamId:held.enrollment.publisherTeamId})),guestOwnerSha256:result.ownerSha256,guestIdentitySha256:result.guestIdentitySha256,providerIdentitySha256:result.providerIdentitySha256,guestSourceCommit:buildIdentity.sourceCommit,guestFingerprint:buildIdentity.fingerprint,modelSelectionSha256:result.selectionSha256,providerAccountSha256:result.accountSha256,configurationSha256:result.configurationSha256,...source},runtime:{...result.runtime,hostReadStartedAt:result.hostReadStartedAt,hostReadCompletedAt:result.hostReadCompletedAt,guestReadStartedAt:result.guestReadStartedAt,guestReadCompletedAt:result.guestReadCompletedAt},...(result.input?{input:{...result.input,hostReadStartedAt:result.hostReadStartedAt,hostReadCompletedAt:result.hostReadCompletedAt,guestReadStartedAt:result.guestReadStartedAt,guestReadCompletedAt:result.guestReadCompletedAt}}:{})};
    },
  };
}

/** Discriminate the native Mac factory result before retaining its custody in callbacks. */
export type CustomerMacSetup = Extract<ReturnType<typeof mountCustomerSetup>, { custody: unknown }>;
export function isCustomerMacSetup(
  value: ReturnType<typeof mountCustomerSetup> | ReturnType<typeof mountCustomerWindowsFirstPartySetup> | undefined
): value is CustomerMacSetup {
  return Boolean(value && 'custody' in value && value.custody && 'authority' in value && value.authority);
}
