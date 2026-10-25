import {computerSetupTermsForImage} from '../../host-setup-shared/src/contracts/customer-computer-setup-image-terms';
import {isCustomerMacStoreRuntime,isAdmittedCustomerMacStoreRuntime,type AdmittedMacStoreRuntime} from './customer-mac-store-runtime';
import { parseComputerSetupInput, computerSetupTermUrl, computerSetupTerms } from '../../host-setup-shared/src/contracts/customer-computer-setup';
import { customerNativeBootstrapPhaseLabel } from '../../host-setup-shared/src/contracts/customer-native-bootstrap-progress';
import type {CustomerDownloadQualification} from './customer-download-observer';
import { bootstrapCustomerHostComputer } from '../../host-setup-shared/src/contracts/customer-host-platform-adapter';
import { customerVmResourceLimits, parseCustomerVmResources } from '../../host-setup-shared/src/contracts/customer-vm-resources';
import type { CustomerNativeVmControls } from './customer-host-vm-control';
import os from 'node:os';
import { isCustomerHostSetupRequestEntry } from '../../host-setup-shared/src/contracts/customer-host-console';
import path from 'node:path';
import { app, ipcMain, BrowserWindow, dialog, shell } from 'electron';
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
import { detectCustomerAccounts, type CustomerAccountDetection } from './customer-account-discovery';
import { copyCustomerGuestAccounts } from './customer-guest-account-copy';
import { customerCodexCopyState } from './customer-codex-copy-state';
import { installCustomerGuestLocalOwner } from './customer-guest-local-owner';
import { bootstrapCustomerGuestNative } from './customer-guest-native-bootstrap';
import { inspectCustomerHostPlatform } from './customer-host-platform';
import { mountCustomerWindowsFirstPartySetup } from './customer-windows-setup-main';
import { openCustomerDeviceConsole } from './customer-device-console';
import { requestCustomerGuestNativeValidation } from './customer-guest-native-validation';
import {readCustomerMacDownloadObservation} from './customer-download-guest-observation';
import {installedCustomerGuestBaseline} from './customer-guest-baseline';
const acceptanceContract=require('../../host-setup-shared/src/contracts/customer-download-native-acceptance.cjs');
import { customerLocalProviders, customerLocalProviderConnectionSchema, type CustomerLocalNativeValidation, type CustomerLocalDraft } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import { customerOAuthAccountRequestSchema, parseCustomerOAuthAccountRequest, customerOAuthProviders, type CustomerModelAccountView } from '../../host-setup-shared/src/contracts/customer-oauth-account';

// Internal first-party IPC contract. The read-only task inspection preload does
// not expose this channel. No principals, file paths or launch commands are inputs.
export const customerSetupRequestSchema = {
  actions: ['open-setup-terms', 'read-vm-control', 'start-vm', 'restart-vm', 'read-resources', 'save-resources', 'stop-for-resources', 'state', 'save', 'detect-accounts', 'connect-provider', 'oauth-provider', 'choose-downloaded-factory', 'create-vm', 'open-vm-setup', 'vm-instructions', 'enroll-vm', 'activate-vm', 'stop-vm', 'open-devices', 'check-native-setup'] as const,
  fields: ['action', 'input'] as const,
  providers: customerLocalProviders,
  providerConnection: customerLocalProviderConnectionSchema,
  oauthProvider: customerOAuthAccountRequestSchema,
};

export function mountCustomerSetup(deps: {
  profile?: string;
  macStoreRuntime?:Readonly<AdmittedMacStoreRuntime>;
  registerIpc?: boolean;
  qualification?():Promise<CustomerDownloadQualification|null>;
  storage: Pick<FileStorageManager, 'get' | 'put'>;
  accounts: Pick<ReturnType<typeof mountCustomerControllerAccounts>, 'list' | 'listExisting' | 'credential' | 'enrollLocalProvider' | 'signInCodex' | 'reuseCodex' | 'codexModels' | 'oauthAccount'>;
  guestModels: (input: { enrollment: NativeCustomerGuestEnrollment; sshArgs: readonly string[]; destination: string; signal: AbortSignal;
    assertLive(): Promise<void>; assertOwner(): Promise<unknown>; provider: 'codex' | 'grok' | 'gemini' | 'claude' | 'muse' | 'antigravity';
    selectedAccountId: string; browserAccountId?: string; employeeName: string; systemPrompt: string; model: string }) => Promise<{ close(): Promise<void>; configuration: Promise<{ agentId: string }> }>;
  window: () => BrowserWindow | null;
  origin: string;
  active?():boolean;
  status(): LocalMacGuestStatus;
  startGuest(options: LocalMacGuestOptions): Promise<unknown>;
  stopGuest(): Promise<unknown>;
  focusGuestWindow?(): Promise<boolean>;
}) {
  if (process.platform === 'win32') return mountCustomerWindowsFirstPartySetup(deps);
  if(isCustomerMacStoreRuntime()&&!isAdmittedCustomerMacStoreRuntime(deps.macStoreRuntime))throw Error('Admitted native App Store setup required');
  const setupPlatform=isCustomerMacStoreRuntime()?'macStore':'mac';
  const entry = new URL('/setup/local-employee', deps.origin).href;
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
  const principal = createCustomerLocalOsOwner(profile, assertRuntime);
  const configuration = customerLocalSetupStorage(deps.storage, principal);
  const codexCopy = customerCodexCopyState(deps.storage);
  const assertScope = async (owner: CustomerLocalOsPrincipal) => {
    if (!sameLocalOsSession(owner, await principal())) throw new Error('Native setup ownership changed');
  };
  const recordModelAccount = (view: CustomerModelAccountView) => {
    modelAccounts = [...modelAccounts.filter(account => account.provider !== view.provider), view];
    detectedAccounts = [...detectedAccounts.filter(account => account.provider !== view.provider), {
      provider: view.provider, status: view.status === 'connected' && view.models.length ? 'available' :
        view.status === 'sign-in-required' ? 'missing' : 'unavailable', source: 'protected-local-login',
    }];
  };
  const checkSelectedAccounts = async (owner: CustomerLocalOsPrincipal, draft: CustomerLocalDraft,
    signal: AbortSignal, assertLive: () => Promise<unknown>) => {
    for (const provider of draft.providers) {
      if (provider === 'codex') {
        const view = await deps.accounts.codexModels(owner, signal, async current => { await assertScope(current); await assertLive(); });
        await assertLive(); recordModelAccount(view);
        if (draft.primaryProvider === provider && !view.models.some(model => model.id === draft.model))
          throw new Error('Choose an available model from your connected account');
        continue;
      }
      recordModelAccount({ provider, status: 'unavailable', models: [] });
      const view = await deps.accounts.oauthAccount(owner, provider, 'refresh', signal,
        async current => { await assertScope(current); await assertLive(); });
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
      const owner = await principal();
      await assertScope(enrollment.owner);
      const assertLive = async () => { await assertScope(owner); await custody.assertLive(enrollment); };
      await installCustomerGuestLocalOwner({ enrollment, sshArgs, destination, signal, assertLive });
      const setup = await configuration.readReady();
      await checkSelectedAccounts(owner, setup, signal, assertLive);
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
      let copiedAccountId = await codexCopy.readyAccountId(owner, enrollment.options.vmId);
      if (!copiedAccountId || setup.providers.some(provider => provider !== 'codex')) {
        const decision = await qualificationConsent()?{response:1}:await dialog.showMessageBox(window, { type: 'question',
          title: 'Connect model accounts', message: 'Use your selected model accounts in this mini computer?',
          detail: `For first setup, copy ${setup.providers.join(', ')} to ${enrollment.options.vmId}. Aglit sends the selected protected accounts over this mini computer’s verified private connection. Accounts already copied into it keep their original login and normal token refresh.`,
          buttons: ['Cancel', 'Copy accounts'], defaultId: 0, cancelId: 0, noLink: true });
        await assertLive(); if (signal.aborted || decision.response !== 1) throw new Error('Account copy cancelled');
        const selected = [];
        for (const provider of setup.providers) {
          const account = await deps.accounts.enrollLocalProvider(owner, provider, signal, assertScope);
          selected.push({ provider, accountId: account.id });
        }
        const codex = selected.find(account => account.provider === 'codex');
        // Retain an uncertain attempt before any guest credential write. Neither
        // cancellation nor a later host sign-in may overwrite that guest account.
        await assertSavedSetup();
        if (codex) await codexCopy.record(owner, enrollment.options.vmId, codex.accountId, 'copying');
        await assertLive();
        await copyCustomerGuestAccounts({ principal: owner, options: enrollment.options,
          guestIp: destination.slice(destination.indexOf('@') + 1), accounts: selected,
          credential: (accountId, provider) => deps.accounts.credential(owner.installationId, accountId, provider), assertLive, signal });
        await assertLive();
        if (codex) await codexCopy.record(owner, enrollment.options.vmId, codex.accountId, 'ready');
        if (codex) copiedAccountId = codex.accountId;
      }
      const native = await bootstrapCustomerGuestNative({ enrollment,
        privateIp: destination.slice(destination.indexOf('@') + 1), assertLive, signal,
        progress: phase => { bootstrapPhase = customerNativeBootstrapPhaseLabel(phase); },
        // The saved first-party setup chooses this fixed guest bootstrap. Genuine
        // OS permission dialogs and all installer/native receipt checks remain.
        assertConsent: assertSavedSetup });
      await assertSavedSetup();
      if (await codexCopy.readyAccountId(owner, enrollment.options.vmId) !== copiedAccountId) throw new Error('Original Codex account copy changed');
      bootstrapPhase = 'Connecting your AI…';
      if (signal.aborted) throw new Error('Native setup cancelled');
      if (native.guidedSteps.length > 10 || native.guidedSteps.some(step => typeof step !== 'string' || !step.trim() || step.length > 1000))
        throw new Error('Native setup guidance unavailable');
      nativeGuidance.set(enrollment.options.vmId, Object.freeze([...native.guidedSteps]));
      // A ready guest keeps its original account, including normal token refresh.
      // The native model selector verifies the guest receipt and private login;
      // host vault contents never replace them during reconnect.
      const selectedAccountId = setup.primaryProvider === 'codex' ? copiedAccountId :
        deps.accounts.list(owner.installationId).find(account => account.provider === setup.primaryProvider)?.id;
      if (!selectedAccountId) throw new Error('Selected AI account unavailable');
      const transport = await deps.guestModels({ enrollment, sshArgs, destination, signal, assertLive,
        assertOwner: () => assertScope(owner), provider: setup.primaryProvider, selectedAccountId,
        ...(setup.providers.includes('codex') && copiedAccountId ? {browserAccountId: copiedAccountId} : {}), employeeName: setup.employeeName, systemPrompt: setup.systemPrompt, model: setup.model });
      const validation = { enrollment,observation:async(since:number,producerSourceCommit:string,viewer?:object)=>readCustomerMacDownloadObservation({sshArgs,destination,signal,assertLive},
        {owner:{kind:'customer-local-guest-owner-v1',installationId:owner.installationId,hostBinding:owner.hostBinding,vmId:enrollment.options.vmId,enrollmentRevision:enrollment.revision},provider:setup.primaryProvider,model:setup.model,employeeName:setup.employeeName,systemPrompt:setup.systemPrompt,baseline:{sourceCommit:installedCustomerGuestBaseline().sourceCommit,fingerprint:installedCustomerGuestBaseline().baselineFingerprint},producerSourceCommit,since,...(viewer?{viewer}:{})}),
        request: (action: 'start' | 'status') => requestCustomerGuestNativeValidation({
        sshArgs, destination, installationId: owner.installationId, signal, assertLive,
      }, action) };
      // A vendor installation never stands in for accepted native browser proof.
      return { close: async () => {
        if (nativeValidation.get(enrollment.options.vmId) === validation)
          nativeValidation.delete(enrollment.options.vmId);
        await transport.close();
      }, configuration: transport.configuration.then(async result => {
        await assertLive();
        if (signal.aborted) throw new Error('Native setup cancelled');
        nativeValidation.set(enrollment.options.vmId, validation);
        return { ...result, readiness: 'installed' as const };
      }) };
    },
  };
  const custody = deps.macStoreRuntime ? new CustomerMacStoreCustody({...custodyDependencies,configurationReady:async()=>{try{await configuration.readReady();return true}catch{return false}}},deps.macStoreRuntime) : new CustomerMacGuestCustody(custodyDependencies);
  const legacyCustody=()=>{if(!(custody instanceof CustomerMacGuestCustody))throw Error('App Store updates are managed by the App Store');return custody};
  const authority = new NativeCustomerMacGuestAuthority(custody);
  const vmControls: CustomerNativeVmControls = {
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
      const busy = configurationSaving || vmOperationPending || active.size > 0 || hostUpdatePreparing || deps.active?.() === false;
      const enrolled = current.state === 'enrolled';
      const runtime = deps.status();
      const live = runtime.state === 'ready' && runtime.vmId === current.vmId;
      return { state: busy ? 'starting' : resources.stopped ? 'stopped' : live ? 'running' : 'unavailable',
        canStart: false,
        canStop: !busy && enrolled && !resources.stopped && live,
        // Existing Mac custody explicitly defers native restart recovery. Never bypass it with bare Tart commands.
        canRestart: false };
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
        event.senderFrame !== event.sender.mainFrame || !isCustomerHostSetupRequestEntry(event.senderFrame.url, entry, action) ||
        !isCustomerHostSetupRequestEntry(event.sender.getURL(), entry, action))
      throw new Error('Customer setup requires its own local window');
    if(action!=='state'&&(qualificationOperation||await deps.qualification?.()))throw Error('Original public qualification owns setup');
    return executeRequest(request);
  };
  // Source-held native composition shares the exact validated action branches;
  // it never manufactures an IPC event or relaxes the renderer's frame checks.
  const executeRequest = async (request:unknown, qualification?:CustomerDownloadQualification) => {
    const window=deps.window();
    if(!window||window.isDestroyed()||!request||typeof request!=='object'||Array.isArray(request))throw Error('Customer setup requires its own local window');
    const fields = request as Record<string, unknown>;
    if (Object.keys(fields).some(key => !customerSetupRequestSchema.fields.includes(key as 'action' | 'input')) ||
        !customerSetupRequestSchema.actions.some(action => action === fields.action) ||
        (!['save', 'save-resources', 'enroll-vm', 'connect-provider', 'oauth-provider', 'create-vm', 'open-setup-terms'].includes(fields.action as string) && fields.input !== undefined))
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
    if (fields.action === 'save-resources') parseCustomerVmResources(fields.input, customerVmResourceLimits(os.cpus().length, os.totalmem()));
    if (fields.action === 'enroll-vm' && (!fields.input || typeof fields.input !== 'object' || Array.isArray(fields.input) ||
        Object.keys(fields.input).join(',') !== 'sshUser' ||
        typeof (fields.input as Record<string, unknown>).sshUser !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test((fields.input as { sshUser: string }).sshUser)))
      throw new Error('Enter the username created inside your mini computer');
    if((deps.active?.()===false||hostUpdatePreparing)&&!['state','read-resources','read-vm-control'].includes(fields.action as string))throw Error('Original Host update is pending');
    const scope = await principal();
    const assertOwner = async () => {
      if(qualification){if(await deps.qualification?.()!==qualification)throw Error('Original native qualification changed');await qualification.assert();}
      if (window.isDestroyed() || window.webContents.isDestroyed() || !qualification&&!isCustomerHostSetupRequestEntry(window.webContents.getURL(), entry, fields.action))
        throw new Error('Customer setup window closed');
      await assertScope(scope);
    };
    await assertOwner();
    if (fields.action === 'read-resources') { await assertOwner(); return custody.readResources(); }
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
      const codexAccountCopy = await codexCopy.state(scope, current.vmId);
      await assertOwner();
      if (!current.vmId || nativeValidation.get(current.vmId) !== validation ||
          deps.status().vmId !== current.vmId || deps.status().state === 'stopped') validation = undefined;
      if (validation && result) validation.status = result;
      const vm = { ...current, runtime: deps.status(), codexAccountCopy,
        ...(bootstrapPhase && deps.status().state === 'starting' ? { phase: bootstrapPhase } : {}),
        ...(current.vmId && nativeGuidance.has(current.vmId) ? { guidedSteps: nativeGuidance.get(current.vmId) } : {}),
        ...(validation?.status ? { nativeValidation: validation.status } : {}) };
      return { localSetupAvailable: true, configurationAvailable: true, requiresConfigurationSave: saved?.requiresSave ?? false,
        detectedAccounts, modelAccounts, draft, vm, platform,setupTerms:current.imageDigest?
          computerSetupTermsForImage(setupPlatform,current.imageDigest,current.tartVersion):computerSetupTerms[setupPlatform] };
    }
    if (fields.action === 'detect-accounts') {
      const controller = new AbortController(); active.add(controller);
      const abort = () => controller.abort(); window.webContents.once('destroyed', abort);
      try {
        detectedAccounts = await detectCustomerAccounts({ principal: scope, assertLive: assertScope, signal: controller.signal });
        if (deps.accounts.listExisting(scope.installationId).some(account => account.provider === 'codex'))
          detectedAccounts = [{ provider: 'codex', status: 'available', source: 'protected-local-login' }];
        modelAccounts = [];
        if (detectedAccounts.some(account => account.provider === 'codex' && account.status === 'available')) {
          recordModelAccount({ provider: 'codex', status: 'unavailable', models: [] });
          try { recordModelAccount(await deps.accounts.codexModels(scope, controller.signal, async owner => { await assertScope(owner); await assertOwner(); })); }
          catch { await assertOwner(); controller.signal.throwIfAborted(); }
        }
        for (const provider of customerOAuthProviders) {
          if (!deps.accounts.listExisting(scope.installationId).some(account => account.provider === provider)) continue;
          recordModelAccount({ provider, status: 'unavailable', models: [] });
          try { recordModelAccount(await deps.accounts.oauthAccount(scope, provider, 'refresh', controller.signal,
            async owner => { await assertScope(owner); await assertOwner(); })); }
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
      const abort = () => controller.abort();
      window.webContents.once('destroyed', abort);
      try {
        recordModelAccount({ provider: input.provider, status: 'unavailable', models: [] });
        const result = await deps.accounts.oauthAccount(scope, input.provider, input.mode, controller.signal,
          async owner => { await assertScope(owner); await assertOwner(); });
        await assertOwner(); recordModelAccount(result); return result;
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
          if (await codexCopy.state(scope, current.vmId) !== 'not-copied')
            throw new Error('The mini computer keeps its existing Codex login. Host sign-in is available only before the first account copy.');
        };
        await assertBeforeCopy();
        if((fields.input as {source:string}).source==='existing-login'){
          await deps.accounts.reuseCodex(scope,controller.signal,async owner=>{await assertScope(owner);await assertBeforeCopy()},window);
        }else{
          const decision = await dialog.showMessageBox(window, { type: 'question', title: 'Sign in to Codex',
          message: 'Sign in with ChatGPT for your mini computer?',
          detail: isCustomerMacStoreRuntime() ? 'Aglit opens OpenAI’s browser sign-in using its verified bundled provider connection. The login stays encrypted inside this app and is copied to your mini computer only after your separate approval. Existing logins outside this app stay unchanged.' : 'Aglit uses the installed, verified official Codex app to open OpenAI’s browser sign-in for first setup. The login is stored encrypted for this computer’s user and copied after you approve setup. This does not replace a login already copied into a mini computer. Your existing Codex app login stays unchanged.',
          buttons: ['Cancel', 'Sign in with ChatGPT'], defaultId: 0, cancelId: 0, noLink: true });
        await assertOwner();
        if (controller.signal.aborted || decision.response !== 1) throw new Error('Codex sign-in cancelled');
        await deps.accounts.signInCodex(scope, controller.signal, async owner => { await assertScope(owner); await assertBeforeCopy(); });
        }
        await assertOwner();
        recordModelAccount(await deps.accounts.codexModels(scope, controller.signal, async owner => { await assertScope(owner); await assertOwner(); }));
        return { success: true };
      } finally { window.webContents.removeListener('destroyed', abort); active.delete(controller); vmOperationPending = false; }
    }
    if (fields.action === 'open-devices') {
      return openCustomerDeviceConsole(assertOwner);
    }
    if (fields.action === 'check-native-setup') {
      if (configurationSaving || vmOperationPending) throw new Error('Finish the current setup step first');
      const current = await custody.current();
      const validation = current.vmId ? nativeValidation.get(current.vmId) : undefined;
      await assertOwner();
      if (current.state !== 'enrolled' || !current.configuration?.agentId || !validation)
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
      if (configurationSaving || vmOperationPending) throw new Error('Wait for the current VM operation to finish');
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
          hasCodexLogin: async id => {
            await assertComputer(id);
            if (await codexCopy.state(scope, id) === 'ready' ||
                deps.accounts.listExisting(scope.installationId).some(account => account.provider === 'codex')) return true;
            const detected = await detectCustomerAccounts({ principal: scope, assertLive: assertScope, signal: controller.signal });
            await assertComputer(id);
            return detected.some(account => account.provider === 'codex' && account.status === 'available');
          },
          signInCodex: async (id, signal) => {
            const assertBeforeCopy = async () => {
              await assertComputer(id);
              if (await codexCopy.state(scope, id) !== 'not-copied') throw Error('The mini computer keeps its existing Codex login');
              controller.signal.throwIfAborted();
            };
            await assertBeforeCopy();
            await deps.accounts.signInCodex(scope, signal, async owner => { await assertScope(owner); await assertBeforeCopy(); });
          },
          bootstrapComputer: async (id, signal) => { await assertComputer(id); const options = await custody.options(); signal.throwIfAborted(); return deps.startGuest(options); },
        }, current.vmId, controller.signal);
      } finally { window.webContents.removeListener('destroyed', abort); active.delete(controller); vmOperationPending = false; }
    }
    if (fields.action === 'stop-vm') {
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
      if (configurationSaving || vmOperationPending || deps.status().state !== 'stopped')
        throw new Error('Stop setup before changing your AI accounts');
      configurationSaving = true;
      const controller = new AbortController(); active.add(controller);
      const abort = () => controller.abort(); window.webContents.once('destroyed', abort);
      try {
        await assertOwner();
        await checkSelectedAccounts(scope, parseCustomerLocalDraft(fields.input), controller.signal, assertOwner);
        const result = await configuration.save(fields.input); await assertOwner(); return result;
      } finally { window.webContents.removeListener('destroyed', abort); active.delete(controller); configurationSaving = false; }
    }
    throw new Error('Unsupported customer setup action');
  };
  if (deps.registerIpc !== false) ipcMain.handle('customer-first-party-setup', handleRequest);
  const assertFactoryUpdateIdle=(ownPrepare=false)=>{
    assertRuntime();if(configurationSaving||vmOperationPending||active.size||hostUpdatePreparing&&!ownPrepare)throw Error('Finish the current setup step before updating Host');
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
    async describeComputer() { const current = await custody.current(), draft = await configuration.read();
      return { name: draft?.employeeName ?? 'New employee', vmId: current.vmId ?? null, controls: current.state === 'enrolled' ? await vmControls.state() :
        { state: 'unavailable' as const, canStart: false, canStop: false, canRestart: false } }; },
    assertSelectionIdle() { assertFactoryUpdateIdle(); if (['starting', 'recovering'].includes(deps.status().state)) throw Error('Finish connecting this mini computer first'); },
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
      if(!draft?.primaryProvider||!draft.model||!held||deps.status().state!=='ready'||current.configuration?.agentId===undefined)throw Error('Original configured customer runtime required');
      await custody.assertLive(held.enrollment);const result=await held.observation(since,producerSourceCommit,viewer);
      if(result.runtime.agentId!==current.configuration.agentId||nativeValidation.get(current.vmId!)!==held||acceptanceContract.canonical(draft)!==acceptanceContract.canonical(await configuration.read()))throw Error('Original customer configuration changed');
      const baseline=installedCustomerGuestBaseline(),provenance=held.enrollment.factoryProvenance,vendor=held.enrollment.vendorProvenance;
      const source=vendor?{setupSource:'official-vendor-image',vendorProvenance:vendor,bootstrapReceiptJson:await custody.readVendorDownloadBootstrap(held.enrollment)}:
        {factoryArchiveSha256:provenance?.archiveSha256??null,factoryCheckpointSha256:provenance?.checkpointSha256??null};
      if(nativeValidation.get(current.vmId!)!==held||acceptanceContract.canonical(draft)!==acceptanceContract.canonical(await configuration.read()))throw Error('Original customer configuration changed');
      return {configuration:{draftSha256:acceptanceContract.hash(acceptanceContract.canonical(draft)),nameSha256:acceptanceContract.hash(draft.employeeName),instructionsSha256:acceptanceContract.hash(draft.systemPrompt),provider:draft.primaryProvider,model:draft.model},
        guest:{vmId:held.enrollment.options.vmId,enrollmentSha256:acceptanceContract.hash(acceptanceContract.canonical({owner:{...held.enrollment.owner,nativeSessionId:null},hostEnrollmentId:held.enrollment.hostEnrollmentId,restoreId:held.enrollment.restoreId,revision:held.enrollment.revision,options:held.enrollment.options,artifact:held.enrollment.artifact,publisherTeamId:held.enrollment.publisherTeamId})),guestOwnerSha256:result.ownerSha256,guestIdentitySha256:result.guestIdentitySha256,providerIdentitySha256:result.providerIdentitySha256,guestSourceCommit:baseline.sourceCommit,guestFingerprint:baseline.baselineFingerprint,modelSelectionSha256:result.selectionSha256,providerAccountSha256:result.accountSha256,configurationSha256:result.configurationSha256,...source},runtime:{...result.runtime,hostReadStartedAt:result.hostReadStartedAt,hostReadCompletedAt:result.hostReadCompletedAt,guestReadStartedAt:result.guestReadStartedAt,guestReadCompletedAt:result.guestReadCompletedAt},...(result.input?{input:{...result.input,hostReadStartedAt:result.hostReadStartedAt,hostReadCompletedAt:result.hostReadCompletedAt,guestReadStartedAt:result.guestReadStartedAt,guestReadCompletedAt:result.guestReadCompletedAt}}:{})};
    },
  };
}
