import {ProjectSmbWorkspace} from './projectSmbWorkspace';
import { recordNativeFilesListing, recordNativeProjectCatalog } from './nativeComputerDiagnostics';
import { isSyncedFilePath, MOBILE_PROJECT_DRIVE } from './folderSyncStorage';
import { readMobileChatModelSelection, readMobileModelSelection, mobileModelProxyDevice, mobileModelPoolId, isMobileTeamPoolId, mobileLocalAccountId, readMobileLocalAccountId, type MobileModelSelection } from './mobileModelSelection';
import { mobilePoolAvailable } from './mobileProviderProxy';
import type { MobileSharedCodexModels } from './mobileSharedCodexModels';
import { resolveCustomerDefaultEmployeeName } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import { mobileOAuthProviders, type MobileOAuthProvider } from '../../host-setup-shared/src/contracts/mobile-agent-setup';
import { AppState, Platform } from 'react-native';
import {
  createRuntimeApiClient, RUNTIME_API_ROUTE_DEFS,
  type ConfigureOnDeviceComputerInput, type ExecuteOnDeviceComputerToolInput,
  type OnDeviceComputerState, type OnDeviceComputerDesktopState, type ControlOnDeviceComputerWindowInput, type OnDeviceComputerToolResult, type RuntimeApiTransport,
} from '@aglit-ai/types/generated/runtime-api-types';
import { MobileWorkspace, resolveWorkspacePath, type WorkspaceSnapshot, type ComputerWorkspace } from './workspace';
import { executeApprovedMobileTool, mobileToolApprovalPolicy } from './toolTrust';
import { requestMobileToolApproval } from './toolApproval';
import { isUserFilePath, userFiles } from './userFiles';
import { MobileTerminal, tokenizeCommand } from './terminal';
import { LinuxComputer, LinuxTerminal } from './linuxComputer';
import { linuxProjectDirectories } from './linuxProjectDrive';
import { validateNativeInput } from './schemaValidation';
import { bindNativeCodexAccount, MobileCodexAdapter, type AgentEvent, type MobileCodexSession } from './provider';
import type { LoginChallenge } from './provider';
import { withMobileComputerExecution, bindMobileBrowserExecution, canContinueMobileBrowserWork, type MobileComputerExecution } from './backgroundExecution';

export type BrowserAction = Extract<ExecuteOnDeviceComputerToolInput, { action: `browser_${string}` }>;
export type ComputerPersistence = {
  syncedFiles?: { io(input:unknown):Promise<unknown>; workspace: ComputerWorkspace; projects(teamId?: string): Promise<Array<{id:string;name:string;path:string;enabled:boolean}>>; cached(path: string): string | undefined; pendingProjects?(): Promise<Array<{name:string;path:string}>>; promotePendingProject?(path:string,groupId:string,assertCurrent?:()=>void): Promise<void>; preserveLegacyDrive?(snapshot: WorkspaceSnapshot): Promise<void> };
  deviceId: string;
  employeeId: string;
  openBrowserProfile(accountKey: string): Promise<import('./browserState').BrowserPersistence>;
  employeeName?: string;
  appearance?: number;
  providerNamespace?: string;
  platform: OnDeviceComputerState['platform'];
  loadWorkspace(): Promise<unknown>;
  saveWorkspace(snapshot: WorkspaceSnapshot): Promise<void>;
  loadLinuxMigration(): Promise<boolean>;
  saveLinuxMigration(): Promise<void>;
  loadConfiguration(): Promise<ConfigureOnDeviceComputerInput | null>;
  saveConfiguration(input: ConfigureOnDeviceComputerInput): Promise<void>;
  loadModelSelection?(): Promise<MobileModelSelection | null>;
  saveModelSelection?(configuration: ConfigureOnDeviceComputerInput, selection: MobileModelSelection): Promise<void>;
};

export type ComputerEvent = AgentEvent | { role: 'system'; text: string };

export class OnDeviceComputer {
  get appearance() { return this.storage.appearance; }
  private browserProfiles = new Map<string, Promise<import('./browserState').BrowserPersistence>>();
  openBrowserProfile(accountKey: string) {
    let profile = this.browserProfiles.get(accountKey);
    if (!profile) {
      profile = this.storage.openBrowserProfile(accountKey).catch(error => { this.browserProfiles.delete(accountKey); throw error; });
      this.browserProfiles.set(accountKey, profile);
    }
    return profile;
  }
  private localToolRunner?: (input: ExecuteOnDeviceComputerToolInput, signal: AbortSignal,
    execute: (snapshot: ExecuteOnDeviceComputerToolInput, present: (input: Readonly<{ action: string }>, signal: AbortSignal) => Promise<boolean>, executionSignal: AbortSignal) => Promise<OnDeviceComputerToolResult>) => Promise<OnDeviceComputerToolResult>;
  bindLocalToolRunner(runner: NonNullable<OnDeviceComputer['localToolRunner']>) {
    this.localToolRunner = runner;
    return () => { if (this.localToolRunner === runner) this.localToolRunner = undefined; };
  }
  readonly client;
  terminal: MobileTerminal | LinuxTerminal;
  private linux: LinuxComputer | null = null;
  get browserHome() { return this.linux?.origin; }
  waitForLinux() { return this.linux?.previewReady() ?? Promise.resolve(); }
  get browserLinuxHandle() { return this.linux?.handle; }
  private projectShare?: ProjectSmbWorkspace;
  setProjectShare(sync?: import('./employeeTool').MobileEmployeeTool['projectSync'], namespace?:string) {
    this.projectShare?.close();
    this.projectShare = sync && namespace ? new ProjectSmbWorkspace(sync,namespace,this.storage.employeeId,this.storage.deviceId) : undefined;
    const share = this.projectShare;
    if (this.terminal instanceof MobileTerminal) this.terminal.setProjectDrive(share ?? this.storage.syncedFiles?.workspace);
    return () => {
      share?.close();
      if (this.projectShare === share) {
        this.projectShare = undefined;
        if (this.terminal instanceof MobileTerminal) this.terminal.setProjectDrive(this.storage.syncedFiles?.workspace);
      }
    };
  }
  private fileWorkspace(path: string): ComputerWorkspace {
    if (this.projectShare && isSyncedFilePath(path)) return this.projectShare;
    if (this.linux || !isSyncedFilePath(path)) return this.workspace;
    if (!this.storage.syncedFiles) throw Error('Synced files are unavailable for this employee');
    return this.storage.syncedFiles.workspace;
  }
  async syncStorage(input: unknown):Promise<unknown> {
    if (this.linux) return this.linux.syncStorage(input);
    if (!this.storage.syncedFiles) throw Error('Phone project sync storage unavailable');
    const result = await this.storage.syncedFiles.io(input);
    if (input && typeof input === 'object' && 'method' in input && ['rename','unlink','mkdir'].includes(String(input.method)) && 'path' in input && typeof input.path === 'string' && input.path.includes('/source/')) this.workspaceListeners.forEach(listener => listener());
    return result;
  }
  async projectDirectories(teamId?: string, includeHidden = false, onIncomplete?: () => void) {
    recordNativeProjectCatalog('runtime',{linuxActive:Boolean(this.linux),hasSyncedStorage:Boolean(this.storage.syncedFiles)});
    if (this.projectShare) return this.projectShare.catalog(teamId, includeHidden, onIncomplete);
    if (!this.linux) return this.storage.syncedFiles?.projects(teamId) ?? [];
    return linuxProjectDirectories(this.linux, teamId);
  }
  projectFilesBusy() { return Boolean(this.activeTurn || this.activeTerminal || this.providerBusy); }
  pendingProjects() { return this.linux ? Promise.resolve([]) : this.storage.syncedFiles?.pendingProjects?.() ?? Promise.resolve([]); }
  async promotePendingProject(path: string, groupId: string, assertCurrent?: () => void) {
    if (this.linux || !this.storage.syncedFiles?.promotePendingProject) throw Error('Pending project storage unavailable');
    await this.storage.syncedFiles.promotePendingProject(path, groupId, assertCurrent);
    this.workspaceListeners.forEach(listener => listener());
  }
  assertIdleForAccountLink() {
    if (this.activeTurn || this.activeTerminal || this.providerBusy) throw Error('Finish the current computer operation before linking its account');
  }
  /** Snapshot an explicitly chosen local folder; registration never moves its original files. */
  async prepareProjectImport(source: string): Promise<(target: string, assertCurrent?: () => void) => Promise<void>> {
    if (resolveWorkspacePath(source) !== source || !source.startsWith('/home/mobile/') || source === MOBILE_PROJECT_DRIVE) throw Error('Choose a project folder');
    const workspace = this.fileWorkspace(source);
    const snapshot: Array<{ relative: string; kind: 'directory' | 'file'; content?: string }> = [];
    let total = 0;
    const collect = async (directory: string, depth = 0): Promise<void> => {
      if (depth > 32) throw Error('Project folder is too deeply nested');
      for (const entry of await workspace.list(directory)) {
        if (snapshot.length >= 500 || !entry.path.startsWith(directory + '/') || resolveWorkspacePath(entry.path) !== entry.path || entry.path.slice(directory.length + 1).includes('/')) throw Error('Project import exceeds the local workspace limit');
        const relative = entry.path.slice(source.length + 1);
        if (entry.kind === 'directory') { snapshot.push({relative,kind:'directory'}); await collect(entry.path, depth + 1); }
        else {
          const content = await workspace.read(entry.path); total += content.length * 3;
          if (total > 2 * 1024 * 1024) throw Error('Project import exceeds the local workspace limit');
          snapshot.push({relative,kind:'file',content});
        }
      }
    };
    await collect(source);
    return async (target, assertCurrent) => {
      assertCurrent?.();
      if (!target.startsWith(MOBILE_PROJECT_DRIVE + '/') || resolveWorkspacePath(target) !== target || target.slice(MOBILE_PROJECT_DRIVE.length + 1).includes('/')) throw Error('Shared project folder required');
      if (target === source || !snapshot.length) return;
      const destination = this.fileWorkspace(target);
      // An existing different project must never be overwritten by a registration.
      if ((await destination.list(target)).length) throw Error('The shared project already contains files; your original folder is retained');
      for (const entry of snapshot) {
        assertCurrent?.();
        const file = target + '/' + entry.relative;
        if (entry.kind === 'directory') await destination.mkdir(file);
        else await destination.write(file, entry.content!);
      }
      this.workspaceListeners.forEach(listener => listener());
    };
  }
  cachedFile(path: string) { if (this.projectShare && isSyncedFilePath(path)) return undefined; if (!this.linux && isSyncedFilePath(path)) return this.storage.syncedFiles?.cached(path); return isUserFilePath(path) ? userFiles.cached(this.state().device_id, path) : this.linux ? this.linux.cachedFile(path) : (this.workspace as MobileWorkspace).read(path); }
  workspace: ComputerWorkspace;
  private configuration: ConfigureOnDeviceComputerInput | null;
  private modelSelection: MobileModelSelection | null = null;
  private ssh?: import('./employeeTool').MobileEmployeeTool['ssh'];
  setSsh(ssh?: import('./employeeTool').MobileEmployeeTool['ssh']) { this.ssh = ssh; }
  private sharedModels?: MobileSharedCodexModels;
  setSharedModels(models?: MobileSharedCodexModels) {
    if (this.sharedModels === models) {
      this.adapter.refreshNativeMemoryServices();
      return;
    }
    this.sharedModels = models;
    this.adapter.refreshNativeMemoryServices();
    if (this.modelSelection?.useModelProxy) {
      this.initialProviderReady = this.providerStatus().catch(() => false);
    }
  }
  modelSettings() { return { useModelProxy: this.modelSelection?.useModelProxy ?? false, connectionId: this.modelSelection?.connectionId ?? null }; }
  private providerConnected = false;
  initialProviderReady: Promise<boolean> = Promise.resolve(false);
  private selectedProvider: MobileOAuthProvider = 'codex';
  private localProviderPreview = false;
  private activeTurn: AbortController | null = null;
  private activeTerminal: AbortController | null = null;
  private desktopListeners = new Set<() => void>();
  private desktop: Pick<OnDeviceComputerDesktopState, 'active_app' | 'windows'> = { active_app: 'desktop', windows: ['terminal', 'files', 'browser'].map(app => ({ app, state: 'closed', maximized: true })) as OnDeviceComputerDesktopState['windows'] };
  private terminalListeners = new Set<() => void>();
  private transcript = 'Aglit mobile shell\nType help to see supported commands.\n';
  private providerBusy = false;
  private readonly adapter: MobileCodexAdapter;
  private listeners = new Set<(event: ComputerEvent) => void>();
  private workspaceListeners = new Set<() => void>();
  private events: ComputerEvent[] = [];
  private browser: ((action: BrowserAction, signal?: AbortSignal) => Promise<OnDeviceComputerToolResult>) | null = null;

  private constructor(private readonly storage: ComputerPersistence, saved: unknown, configuration: ConfigureOnDeviceComputerInput | null) {
    this.configuration = configuration; this.selectedProvider = configuration?.provider ?? 'codex';
    this.workspace = new MobileWorkspace(saved, snapshot => storage.saveWorkspace(snapshot), () => this.workspaceListeners.forEach(listener => listener()));
    this.terminal = new MobileTerminal(this.workspace as MobileWorkspace, async url => (await this.browserAction({ action: 'browser_navigate', url })).text, storage.syncedFiles?.workspace, () => this.workspaceListeners.forEach(listener => listener()));
    this.adapter = new MobileCodexAdapter((input, signal, execution, _id, riskScore) => this.executeTool(input, signal, execution, undefined, riskScore), event => this.emit(event), undefined, () => ({ namespace: storage.providerNamespace, provider: this.selectedProvider, model: this.modelSelection?.model ?? this.configuration?.model, proxyDeviceId: this.localProviderPreview ? undefined : mobileModelProxyDevice(this.modelSelection), poolId: this.localProviderPreview ? undefined : mobileModelPoolId(this.modelSelection), sharedModels: this.sharedModels }));
    // The closure is the native capability. No HTTP server, IDs, or web-page messages grant access.
    const transport: RuntimeApiTransport = async request => {
      const schema = RUNTIME_API_ROUTE_DEFS[request.operationId]?.requestBodySchema;
      if (schema) validateNativeInput(schema, request.input);
      let result: unknown;
      switch (request.operationId) {
        case 'getOnDeviceComputer':
          if (Object.keys(request.input).length) throw new Error('Unexpected state input');
          result = this.state(); break;
        case 'getOnDeviceComputerDesktop':
          if (Object.keys(request.input).length) throw new Error('Unexpected desktop input');
          result = this.desktopState(); break;
        case 'controlOnDeviceComputerWindow': result = this.controlWindow(request.input as ControlOnDeviceComputerWindowInput); break;
        case 'stopOnDeviceComputerOperation': this.stop(); result = this.desktopState(); break;
        case 'configureOnDeviceComputer': result = await this.configure(request.input as ConfigureOnDeviceComputerInput); break;
        case 'executeOnDeviceComputerTool': result = await this.executeTool(request.input as ExecuteOnDeviceComputerToolInput); break;
        case 'runOnDeviceComputerTurn': result = { text: await this.run((request.input as { message: string }).message) }; break;
        default: throw new Error('This operation is unavailable on the mobile computer');
      }
      return result as never;
    };
    this.client = createRuntimeApiClient({ transport });
  }

  static async open(storage: ComputerPersistence, sharedModels?: MobileSharedCodexModels) {
    // Independent saved reads; validation still precedes any provider binding.
    const [configuration, workspace, modelSelection] = await Promise.all([storage.loadConfiguration(), storage.loadWorkspace(), storage.loadModelSelection?.()]);
    if (configuration) validateNativeInput(RUNTIME_API_ROUTE_DEFS.configureOnDeviceComputer.requestBodySchema!, configuration);
    bindNativeCodexAccount(storage.providerNamespace, configuration?.provider ?? 'codex');
    const computer = new OnDeviceComputer(storage, workspace, configuration);
    computer.modelSelection = modelSelection ?? null;
    computer.sharedModels = sharedModels;
    computer.linux = await LinuxComputer.open(storage.providerNamespace, storage.deviceId, () => computer.workspaceListeners.forEach(listener => listener()), text => computer.appendTerminal(text));
    if (computer.linux) {
      computer.linux.prepare((computer.workspace as MobileWorkspace).exportSnapshot(), storage.loadLinuxMigration, storage.saveLinuxMigration);
      computer.workspace = computer.linux.workspace;
      computer.terminal = new LinuxTerminal(computer.linux, async url => (await computer.browserAction({ action: 'browser_navigate', url })).text);
      computer.appendTerminal((computer.linux.nativeAndroid ? 'Native Android shell and Node.js ready. Project port 8000 is available at ' : 'Starting this computer’s ARM64 Linux guest. Its port 8000 is available at ') + computer.linux.origin + '\n');
    } else if (storage.syncedFiles?.preserveLegacyDrive) {
      await storage.syncedFiles.preserveLegacyDrive((computer.workspace as MobileWorkspace).exportSnapshot());
    }
    // Opening saved local work must not wait for provider startup or account RPCs.
    // Inference and setup still verify the original provider through the adapter.
    const providerStarted = performance.now();
    computer.initialProviderReady = computer.providerStatus().catch(error => {
      computer.emit({ role: 'system', text: `Provider is unavailable: ${(error as Error).message}` });
      return false;
    }).then(connected => {
      console.info('[MobileStartupTiming]', JSON.stringify({ stage: 'provider-ready', ms: Math.round(performance.now() - providerStarted), connected }));
      return connected;
    });
    return computer;
  }

  state(): OnDeviceComputerState {
    return { device_id: this.storage.deviceId, name: this.configuration?.name ?? 'This phone',
      assistant_name: this.configuration?.assistant_name ?? this.storage.employeeName ?? resolveCustomerDefaultEmployeeName('mobile'), system_prompt: this.configuration?.system_prompt ?? '', model: this.configuration?.model ?? '',
      configured: Boolean(this.configuration), provider: this.selectedProvider, provider_connected: this.providerConnected,
      execution_target: 'on-device-computer', platform: this.storage.platform };
  }

  subscribe(listener: (event: ComputerEvent) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  subscribeWorkspace(listener: () => void) { this.workspaceListeners.add(listener); return () => { this.workspaceListeners.delete(listener); }; }
  history(): readonly ComputerEvent[] { return this.events; }
  private emit(event: ComputerEvent) {
    this.events = [...this.events, event].slice(-150);
    this.listeners.forEach(listener => listener(event));
  }
  browserPageUrl?: () => string | undefined;
  browserVideoPreview?: (url: string) => Promise<import('./mobileCapture').MobileDesktopSnapshot | undefined> | undefined;
  attachBrowser(handler: NonNullable<OnDeviceComputer['browser']>, pageUrl: NonNullable<OnDeviceComputer['browserPageUrl']>, videoPreview: NonNullable<OnDeviceComputer['browserVideoPreview']>) {
    this.browser = handler;
    this.browserPageUrl = pageUrl;
    this.browserVideoPreview = videoPreview;
    return () => {
      if (this.browser !== handler) return;
      this.browser = null;
      this.browserPageUrl = undefined;
      this.browserVideoPreview = undefined;
    };
  }
  desktopState(): OnDeviceComputerDesktopState {
    return { ...this.desktop, windows: this.desktop.windows.map(window => ({ ...window })), terminal_text: this.transcript,
      terminal_cwd: this.terminal.cwd, terminal_running: Boolean(this.activeTerminal) };
  }
  subscribeDesktop(listener: () => void) { this.desktopListeners.add(listener); return () => { this.desktopListeners.delete(listener); }; }
  private publishDesktop() { this.desktopListeners.forEach(listener => listener()); }
  private controlWindow(input: ControlOnDeviceComputerWindowInput) {
    validateNativeInput(RUNTIME_API_ROUTE_DEFS.controlOnDeviceComputerWindow.requestBodySchema!, input);
    const window = this.desktop.windows.find(window => window.app === input.app)!;
    if (input.operation === 'close' || input.operation === 'minimize') {
      window.state = input.operation === 'close' ? 'closed' : window.state === 'closed' ? 'closed' : 'minimized';
      if (this.desktop.active_app === input.app) this.desktop.active_app = 'desktop';
    } else {
      for (const other of this.desktop.windows) if (other.app !== input.app && other.state === 'open') other.state = 'minimized';
      window.state = 'open'; this.desktop.active_app = input.app;
      if (input.operation === 'maximize') window.maximized = true;
      if (input.operation === 'restore') window.maximized = false;
    }
    this.publishDesktop(); return this.desktopState();
  }
  terminalHistory() { return this.transcript; }
  subscribeTerminal(listener: () => void) { this.terminalListeners.add(listener); return () => { this.terminalListeners.delete(listener); }; }
  private appendTerminal(text: string, clear = false) {
    this.transcript = clear ? '' : (this.transcript + text).slice(-64000);
    this.terminalListeners.forEach(listener => listener()); this.publishDesktop();
  }
  stop() { this.activeTurn?.abort(); this.activeTerminal?.abort(); }
  get configuredProvider(): MobileOAuthProvider { return this.configuration?.provider ?? 'codex'; }
  providerSupported(provider: MobileOAuthProvider) { return this.adapter.supports(provider); }
  selectProvider(provider: MobileOAuthProvider, localAccounts = false, resetDraft = false) {
    if (this.activeTurn || this.providerBusy) throw new Error('Wait for the current provider operation');
    if (!(resetDraft && !this.configuration && this.modelSelection) && this.selectedProvider === provider && this.localProviderPreview === localAccounts) return;
    if (!this.providerSupported(provider)) throw new Error('This OAuth provider is unavailable in this native build');
    if (!this.configuration) this.modelSelection = null;
    // Local settings previews retain the saved source until Save or cancellation.
    this.localProviderPreview = localAccounts;
    this.selectedProvider = provider; this.providerConnected = false; this.adapter.clear();
    bindNativeCodexAccount(this.storage.providerNamespace, provider);
  }
  private providerCheck?: { current(): boolean; result: Promise<boolean> };
  async providerStatus() {
    // Startup, voice discovery and the first message can overlap. Share one
    // account check only for the same provider, model and connection.
    if (this.providerCheck?.current()) return this.providerCheck.result;
    const provider = this.selectedProvider, selection = this.modelSelection, shared = this.sharedModels;
    const preview = this.localProviderPreview;
    const current = () => provider === this.selectedProvider && selection === this.modelSelection &&
      shared === this.sharedModels && preview === this.localProviderPreview;
    const result: Promise<boolean> = this.adapter.connected(undefined, {}).then(connected => {
      if (!current() || this.providerCheck?.result !== result) return false;
      this.providerConnected = connected;
      return connected;
    }).finally(() => {
      if (this.providerCheck?.result === result) this.providerCheck = undefined;
    });
    this.providerCheck = { current, result };
    return result;
  }
  async updateCodexMemory(input: { name: string; text: string; expectedText: string }) {
    if (this.activeTurn || this.providerBusy) throw new Error('Wait for the current operation before editing memories');
    this.providerBusy = true;
    try { await this.adapter.updateMemory(input); }
    finally { this.providerBusy = false; }
  }
  codexMemories() { return this.adapter.memories(); }
  sharedCodexMemories(input:{memory_query?:string;memory_path?:string}) {return this.adapter.sharedMemories(input);}
  /** Original native settings only; never selected by a model namespace. */
  nativeMemorySharingState() { return this.adapter.nativeMemorySharingState(); }
  async prepareNativeMemorySharing(enabled=true) {
    if (this.activeTurn || this.providerBusy) throw new Error('Wait for the current operation before sharing memories');
    const share = await this.adapter.prepareNativeMemorySharing(enabled);
    return async () => {
      if (this.activeTurn || this.providerBusy) throw new Error('Wait for the current operation before sharing memories');
      this.providerBusy = true;
      try { await share(); } finally { this.providerBusy = false; }
    };
  }
  providerModels() { return this.adapter.models(); }
  localCodexPlan() { return this.adapter.localCodexPlan(); }
  private availablePools() {
    return mobilePoolAvailable && this.storage.providerNamespace && this.sharedModels ? this.sharedModels.poolConnections() : Promise.resolve([]);
  }
  private localCatalogRead?: { key: string; result: ReturnType<OnDeviceComputer['localModelAccounts']> };
  private async readLocalCatalog(providers: readonly MobileOAuthProvider[]) {
    const key = providers.join(',');
    if (this.localCatalogRead?.key === key) return this.localCatalogRead.result;
    if (this.activeTurn || this.providerBusy) throw new Error('Wait for the current provider operation');
    this.providerBusy = true;
    const result = this.localModelAccounts(providers);
    this.localCatalogRead = { key, result };
    try { return await result; }
    finally { this.localCatalogRead = undefined; this.providerBusy = false; }
  }
  async modelCatalog(useModelProxy = this.modelSettings().useModelProxy, connectionId = this.modelSettings().connectionId, localOnly = false) {
    if (!useModelProxy || localOnly) {
      const selectedProvider = this.selectedProvider;
      const specificProvider = mobileOAuthProviders.find(provider => readMobileLocalAccountId(provider, connectionId ?? undefined));
      const sharedModels = this.sharedModels;
      const [local, pools, shared] = await Promise.allSettled([
        this.readLocalCatalog(specificProvider ? [specificProvider] : [selectedProvider, ...mobileOAuthProviders.filter(provider => provider !== selectedProvider)]),
        localOnly || specificProvider ? [] : this.availablePools(),
        localOnly || specificProvider ? [] : sharedModels?.connections() ?? [],
      ]);
      const accounts = [...(pools.status === 'fulfilled' ? pools.value : []),
        ...(local.status === 'fulfilled' ? local.value.accounts : []), ...(shared.status === 'fulfilled' ? shared.value : [])];
      if (this.selectedProvider !== selectedProvider || (!localOnly && this.sharedModels !== sharedModels)) throw Error('Phone account changed during model discovery');
      if (!accounts.some(account => account.available && account.models.length > 0)) {
        const failure = [local, pools, shared].find(result => result.status === 'rejected');
        if (failure?.status === 'rejected') throw failure.reason;
        if (local.status === 'fulfilled' && local.value.failure) throw local.value.failure;
      }
      return { models: local.status === 'fulfilled' ? local.value.models : [], accounts, proxyingEnabled: accounts.length > 0 };
    }
    if (!this.sharedModels) throw new Error('Sign in to Aglit to use shared models');
    if (isMobileTeamPoolId(connectionId)) {
      const accounts = await this.availablePools();
      const selected = accounts.find(row => row.id === connectionId);
      if (!selected) throw new Error('Model Account Pool unavailable');
      return { models: selected.models, accounts, proxyingEnabled: true };
    }
    const accounts = await this.sharedModels.connections();
    const selected = connectionId ? accounts.find(row => row.id === connectionId) : accounts[0];
    if (connectionId && !selected) throw new Error('Shared model connection unavailable');
    // Only an explicitly selected connection may initiate native verification.
    const models = connectionId && selected ? await this.sharedModels.catalog(selected.device_id) : selected?.models ?? [];
    const resolved = connectionId && selected ? accounts.map(row => row.id === selected.id ? { ...row, available: models.length > 0, models } : row) : accounts;
    return { models, accounts: resolved, proxyingEnabled: accounts.length > 0 };
  }
  private async localModelAccounts(providers: readonly MobileOAuthProvider[]) {
    const accounts: import('@aglit-ai/types').RuntimeApi.ModelConnectionSnapshot['connections'] = [];
    let models: { id: string; name: string; provider: MobileOAuthProvider }[] = [];
    let failure: unknown;
    for (const provider of providers) {
      const adapter = new MobileCodexAdapter(async () => { throw Error('Inferences are not available from model discovery'); }, () => {}, undefined,
        () => ({ namespace: this.storage.providerNamespace, provider }));
      if (!adapter.supports(provider)) continue;
      try {
        const active = (await adapter.accounts()).find(account => account.selected);
        if (!active) continue;
        const available = (await adapter.models(false)).map(model => ({ ...model, provider }));
        const confirmed = (await adapter.accounts()).find(account => account.selected);
        if (confirmed?.id !== active.id) throw Error('Phone account changed during model discovery');
        if (provider === providers[0]) models = available;
        if (available.length) accounts.push({ id: mobileLocalAccountId(provider, active.id), name: active.label,
          kind: 'local', available: true, models: available });
      } catch (error) { failure ??= error; }
    }
    return { accounts, models, failure };
  }
  async providerAccounts() {
    if (this.configuration || this.selectedProvider !== 'codex') return this.adapter.accounts();
    const sharedModels = this.sharedModels;
    const [pools, shared, local] = await Promise.allSettled([
      this.availablePools(), sharedModels?.connections() ?? [], this.adapter.accounts(),
    ]);
    if (this.configuration || this.selectedProvider !== 'codex') throw new Error('Provider account changed');
    // The local OAuth account can be used while the optional shared catalog is
    // unavailable or while its account server binding is being refreshed.
    const sharedCurrent = this.sharedModels === sharedModels;
    const availablePools = sharedCurrent && pools.status === 'fulfilled'
      ? pools.value.filter(pool => pool.available && pool.models.length > 0) : [];
    if (local.status === 'rejected' && !availablePools.length) throw local.reason;
    const localAccounts = local.status === 'fulfilled' ? local.value : [];
    const remoteAccounts = sharedCurrent && shared.status === 'fulfilled' ? shared.value : [];
    const selected = this.modelSelection?.connectionId;
    const sharedAccounts = [...availablePools, ...remoteAccounts].map(account => ({ id: account.id, label: account.name.slice(0, 256), selected: selected === account.id }));
    const selectedShared = sharedAccounts.find(account => account.selected);
    return [...(selectedShared ? [selectedShared] : []), ...sharedAccounts.filter(account => !account.selected && isMobileTeamPoolId(account.id)),
      ...(selected ? localAccounts.map(account => ({ ...account, selected: false })) : localAccounts),
      ...sharedAccounts.filter(account => !account.selected && !isMobileTeamPoolId(account.id))].slice(0, 32);
  }
  async selectProviderAccount(id: string) {
    if (this.activeTurn || this.providerBusy) throw new Error('Wait for the current provider operation');
    this.providerBusy = true;
    const previous = this.modelSelection;
    try {
      if (!this.configuration && this.selectedProvider === 'codex' && (id.startsWith('remote:') || isMobileTeamPoolId(id))) {
        const models = this.sharedModels;
        const accounts = isMobileTeamPoolId(id) ? await this.availablePools() : await models?.connections() ?? [];
        if (models !== this.sharedModels) throw new Error('Model account changed');
        const account = accounts.find(row => row.id === id);
        if (!account?.models.length) throw new Error('Shared model connection unavailable');
        this.modelSelection = readMobileModelSelection({ provider: 'codex', model: account.models[0].id,
          useModelProxy: true, connectionId: account.id });
        this.adapter.clear();
      } else {
        if (!this.configuration) this.modelSelection = null;
        await this.adapter.selectAccount(id);
      }
      this.providerConnected = await this.adapter.connected();
    } catch (error) { this.modelSelection = previous; this.adapter.clear(); throw error; }
    finally { this.providerBusy = false; }
  }
  agentSettings() {
    return { voiceGender: this.configuration?.voice_gender, enableAutopilotByDefault: this.configuration?.enable_autopilot_by_default === true,
      riskInstructions: this.configuration?.risk_instructions ?? '', skillNotes: this.configuration?.skill_notes ?? '' };
  }
  async updateApprovalSettings(settings: { enableAutopilotByDefault: boolean; riskInstructions: string }) {
    await this.updateSavedSettings({ enable_autopilot_by_default: settings.enableAutopilotByDefault, risk_instructions: settings.riskInstructions });
  }
  async updateSkillNotes(text: string) { await this.updateSavedSettings({ skill_notes: text }); }
  private async updateSavedSettings(updates: Partial<ConfigureOnDeviceComputerInput>) {
    if (!this.configuration) throw new Error('Finish computer setup first');
    if (this.activeTurn || this.providerBusy) throw new Error('Stop the current operation before changing agent settings');
    const next = { ...this.configuration, ...updates };
    validateNativeInput(RUNTIME_API_ROUTE_DEFS.configureOnDeviceComputer.requestBodySchema!, next);
    await this.storage.saveConfiguration(next); this.configuration = next;
  }
  private effectiveSystemPrompt() {
    return [this.configuration?.system_prompt, this.configuration?.skill_notes,
      this.configuration?.risk_instructions ? 'Approval guidance:\n' + this.configuration.risk_instructions : ''].filter(Boolean).join('\n\n');
  }
  async updateSystemPrompt(systemPrompt: string) {
    if (!this.configuration) throw new Error('Finish computer setup first');
    if (this.activeTurn || this.providerBusy) throw new Error('Stop the current operation before changing the system prompt');
    const next = { ...this.configuration, system_prompt: systemPrompt };
    await this.storage.saveConfiguration(next); this.configuration = next;
  }
  async updateName(name: string, voiceGender?: 'female' | 'male') {
    if (!this.configuration) throw new Error('Finish computer setup first');
    if (this.activeTurn || this.providerBusy) throw new Error('Stop the current operation before changing the agent name');
    const next = { ...this.configuration, assistant_name: name, ...(voiceGender === undefined ? {} : { voice_gender: voiceGender }) };
    await this.storage.saveConfiguration(next); this.configuration = next;
  }
  async updateModelSelection(provider: string, model: string, proxy?: { useModelProxy?: boolean; connectionId?: string | null }) {
    if(!this.configuration)throw new Error('Connect the selected provider in computer setup first');
    if(provider!==this.configuredProvider){
      if(proxy?.useModelProxy||provider!==this.selectedProvider||!this.providerConnected)throw new Error('Connect and verify the selected provider first');
      await this.configure({...this.configuration,provider:this.selectedProvider,model});
      return;
    }
    if (this.activeTurn || this.providerBusy) throw new Error('Stop the current operation before changing models');
    const selection = readMobileModelSelection({ provider, model,
      useModelProxy: proxy?.useModelProxy ?? this.modelSettings().useModelProxy,
      connectionId: proxy?.connectionId === undefined ? (proxy?.useModelProxy === false ? null : this.modelSettings().connectionId) : proxy.connectionId });
    const catalog = await this.modelCatalog(selection.useModelProxy, selection.connectionId);
    if (this.activeTurn || this.providerBusy) throw new Error('Stop the current operation before changing models');
    if (!catalog.models.some(candidate => candidate.id === model)) throw new Error('Choose an available account model');
    if (!this.storage.saveModelSelection) throw new Error('Update the mobile app to save shared model settings');
    this.providerBusy = true;
    try {
      const next = { ...this.configuration, model };
      await this.storage.saveModelSelection(next, selection);
      this.configuration = next; this.modelSelection = selection; this.adapter.clear();
      this.providerConnected = await this.adapter.connected();
    } finally { this.providerBusy = false; }
  }

  get supportsChatGPT() { return this.adapter.available; }
  clearConversation() { if (this.activeTurn) throw new Error('Stop the current turn first'); this.adapter.clear(); this.events = []; }

  async connectChatGPT(model: string, signal: AbortSignal, onChallenge: (challenge: LoginChallenge | null) => void, forceLogin = false) {
    if (this.activeTurn || this.providerBusy) throw new Error('Wait for the current provider operation');
    if ((!forceLogin && !model.trim() && this.selectedProvider === 'codex') || model.length > 128) throw new Error('Choose a model');
    this.providerBusy = true;
    const sharedDraft = forceLogin && !this.configuration && this.modelSelection?.useModelProxy ? this.modelSelection : null;
    const sharedModels = this.sharedModels;
    const wasConnected = this.providerConnected;
    if (sharedDraft) { this.modelSelection = null; this.providerConnected = false; }
    try {
      await this.adapter.authorize(model.trim(), signal, onChallenge, forceLogin);
      if (signal.aborted) throw new Error('Connection cancelled');
      this.providerConnected = true; this.adapter.clear();
    } catch (error) {
      if (sharedDraft && this.sharedModels === sharedModels) {
        this.modelSelection = sharedDraft; this.providerConnected = wasConnected; this.adapter.clear();
      }
      throw error;
    } finally { this.providerBusy = false; }
  }
  async disconnect() {
    if (this.activeTurn || this.providerBusy) throw new Error('Stop the current operation first');
    this.providerCheck = undefined;
    await this.adapter.disconnect(); this.providerConnected = false; this.adapter.clear();
  }

  private async configure(input: ConfigureOnDeviceComputerInput) {
    if (this.activeTurn || this.providerBusy) throw new Error('Stop the current operation before changing configuration');
    validateNativeInput(RUNTIME_API_ROUTE_DEFS.configureOnDeviceComputer.requestBodySchema!, input);
    const normalized = { ...this.configuration, ...input, provider: input.provider ?? this.selectedProvider, name: input.name.trim(), assistant_name: input.assistant_name.trim(), model: input.model.trim(), ...(input.system_prompt !== undefined ? { system_prompt: input.system_prompt } : {}) };
    if (!normalized.name || !normalized.assistant_name || !normalized.model) throw new Error('Complete the computer name, assistant name and model');
    if (normalized.provider !== this.selectedProvider || !this.providerConnected) throw new Error('Connect and verify the selected provider first');
    if (this.modelSelection?.useModelProxy && this.modelSelection.provider === normalized.provider) {
      if (!this.storage.saveModelSelection) throw new Error('Update the mobile app to save shared model settings');
      const selection = readMobileModelSelection({ ...this.modelSelection, model: normalized.model });
      await this.storage.saveModelSelection(normalized, selection);
      this.modelSelection = selection;
    } else {
      await this.storage.saveConfiguration(normalized);
      if (this.modelSelection?.provider !== normalized.provider || this.modelSelection?.model !== normalized.model) this.modelSelection = null;
    }
    this.configuration = normalized; this.adapter.clear();
    return this.state();
  }

  async executeTool(input: ExecuteOnDeviceComputerToolInput, signal?: AbortSignal, execution?: MobileComputerExecution, present?: (input: Readonly<{ action: string }>, signal: AbortSignal) => Promise<boolean>, riskScore?: number): Promise<OnDeviceComputerToolResult> {
    validateNativeInput(RUNTIME_API_ROUTE_DEFS.executeOnDeviceComputerTool.requestBodySchema!, input);
    if (!present && this.localToolRunner && mobileToolApprovalPolicy(input.action, riskScore, this.configuration?.enable_autopilot_by_default === true) === 'approval_required') {
      const ownedSignal = signal ?? new AbortController().signal;
      return this.localToolRunner(input, ownedSignal, (snapshot, presenter, executionSignal) => this.executeTool(snapshot, executionSignal, execution, presenter, riskScore));
    }
    const execute = (toolSignal: AbortSignal) => executeApprovedMobileTool(
      input, toolSignal,
      (approved, approvalSignal) => requestMobileToolApproval(approved, approvalSignal, `Mobile computer ${this.storage.deviceId}`, present),
      (approved, approvedSignal) => this.performTool(approved, approvedSignal, execution), riskScore, this.configuration?.enable_autopilot_by_default === true
    );
    // Model tools reuse their turn's native lease. The codex exec command also
    // delegates lifetime protection to its provider turn rather than nesting it.
    if (input.action !== 'terminal_execute' || execution || /^codex(?:\s|$)/.test(input.command.trim())) {
      const result = await execute(signal ?? new AbortController().signal);
      if (input.action === 'terminal_execute') execution?.progress();
      return result;
    }
    return withMobileComputerExecution('Terminal command', signal, async terminalExecution => {
      const result = await execute(terminalExecution.signal);
      terminalExecution.progress();
      return result;
    });
  }

  private async performTool(input: ExecuteOnDeviceComputerToolInput, signal?: AbortSignal, execution?: MobileComputerExecution): Promise<OnDeviceComputerToolResult> {
    validateNativeInput(RUNTIME_API_ROUTE_DEFS.executeOnDeviceComputerTool.requestBodySchema!, input);
    if (signal?.aborted) throw new Error('Stopped');
    switch (input.action) {
      case 'files_pick':
      case 'photos_pick': {
        const entries = await userFiles.pick(this.state().device_id, input.action === 'photos_pick');
        if (signal?.aborted) throw new Error('Stopped');
        return { text: entries.map(entry => entry.path).join('\n'), entries };
      }
      case 'photos_save': {
        const receipt = await userFiles.savePhoto(this.state().device_id, input.path);
        return { text: 'Saved to Photos', path: input.path, asset_identifier: receipt.assetIdentifier };
      }
      case 'system_open_link': await userFiles.openLink(input.url); return { text: `Opened ${input.url}` };
      case 'files_list': {
        const diagnostic={pathClass:(input.path==='/'?'root':input.path==='/home/mobile'?'home':isSyncedFilePath(input.path)?'drive':'other') as 'root'|'home'|'drive'|'other',storageSyncedFilesPresent:Boolean(this.storage.syncedFiles)};
        recordNativeFilesListing('started',diagnostic);
        try {
        if (isUserFilePath(input.path) && input.path !== '/user-files') throw new Error('Selected documents are files. List /user-files to see selected items.');
        const entries = isUserFilePath(input.path) ? await userFiles.list(this.state().device_id) : await this.fileWorkspace(input.path).list(input.path);
        if ((input.path === '/' || input.path === '/home/mobile') && this.storage.syncedFiles && !entries.some(entry => entry.path === MOBILE_PROJECT_DRIVE)) entries.unshift({ kind: 'directory', name: MOBILE_PROJECT_DRIVE.split('/').pop()!, path: MOBILE_PROJECT_DRIVE });
        if (input.path === '/' && Platform.OS === 'ios') entries.push({ kind: 'directory', name: 'Selected files', path: '/user-files' });
        recordNativeFilesListing('complete',{...diagnostic,resultDriveIncluded:entries.some(entry=>entry.path===MOBILE_PROJECT_DRIVE)});
        return { text: entries.map(entry => `${entry.kind === 'directory' ? 'directory' : 'file'} ${entry.path}`).join('\n'), entries };
        } catch(error) {recordNativeFilesListing('failed',diagnostic);throw error;}
      }
      case 'files_read': return { text: isUserFilePath(input.path) ? await userFiles.read(this.state().device_id, input.path) : await this.fileWorkspace(input.path).read(input.path), path: input.path };
      case 'files_write':
        if (isUserFilePath(input.path)) await userFiles.write(this.state().device_id, input.path, input.content, input.expected_content);
        else await this.fileWorkspace(input.path).write(input.path, input.content, input.expected_content);
        return { text: `Saved ${input.path}`, path: input.path };
      case 'files_edit':
        if (isUserFilePath(input.path)) await userFiles.edit(this.state().device_id, input.path, input.old_text, input.new_text);
        else await this.fileWorkspace(input.path).edit(input.path, input.old_text, input.new_text);
        return { text: `Edited ${input.path}`, path: input.path };
      case 'files_mkdir':
        if (isUserFilePath(input.path)) throw new Error('Choose existing documents through Files. Folder creation is available in the workspace.');
        await this.fileWorkspace(input.path).mkdir(input.path); return { text: `Created ${input.path}` };
      case 'files_delete':
        if (isUserFilePath(input.path)) throw new Error('Delete original documents or photos in the Files or Photos app.');
        await this.fileWorkspace(input.path).remove(input.path); return { text: `Deleted ${input.path}` };
      case 'window_control': this.controlWindow({ app: input.app, operation: input.operation }); return { text: `${input.app}: ${input.operation}` };
      case 'terminal_execute': {
        if (this.activeTerminal) throw new Error('A terminal command is already running');
        const controller = new AbortController(); this.activeTerminal = controller; this.publishDesktop();
        const cancel = () => controller.abort();
        signal?.addEventListener('abort', cancel, { once: true });
        if (signal?.aborted) cancel();
        this.appendTerminal(`\n${this.terminal.cwd} $ ${input.command}\n`);
        try {
          let text: string;
          if (/^codex(?:\s|$)/.test(input.command.trim())) {
            const words = tokenizeCommand(input.command);
            if (words[1] !== 'exec' || words.length !== 3 || !words[2].trim()) throw new Error('Use codex exec "your request"');
            if (this.activeTurn) throw new Error('Codex is already running');
            // The wrapper is a model turn; allow that turn's own terminal tools to run.
            this.activeTerminal = null;
            text = await this.run(words[2], controller.signal);
          } else if (/^ssh(?:\s|$)/.test(input.command.trim())) {
            const words = tokenizeCommand(input.command);
            if (words.length !== 4 || words[2] !== '--command' || !words[3].trim()) throw new Error('Use ssh DEVICE_ID --command "command"');
            if (!this.ssh) throw new Error('Sign in and pair the target computer before SSH');
            const result = await this.ssh({ action: 'ssh_execute', device_id: words[1], command: words[3] }, controller.signal);
            text = String(result.output ?? '') + `\n[SSH exit ${result.exit_code}]`;
          } else text = await this.terminal.execute(input.command, controller.signal);
          this.appendTerminal(this.linux && !/^(help|open|codex|ssh)(?:\s|$)/.test(input.command.trim()) ? '' : `${text}\n`, input.command.trim() === 'clear');
          return { text };
        } catch (error) { this.appendTerminal(`${(error as Error).message}\n`); throw error; }
        finally { signal?.removeEventListener('abort', cancel); if (this.activeTerminal === controller) this.activeTerminal = null; this.publishDesktop(); }
      }
      default: return this.browserAction(input, signal, execution);
    }
  }

  private async browserAction(input: BrowserAction, signal?: AbortSignal, execution?: MobileComputerExecution) {
    const foregroundRequired = () => new Error('Return to Aglit to continue browser work. Browser interaction and approvals require the app to be active.');
    if (AppState.currentState !== 'active' && !execution?.canContinueInBackground?.()) throw foregroundRequired();
    if (signal?.aborted) throw signal.reason ?? new Error('Stopped');
    if (!this.browser) throw new Error('Open this computer in the app to use its browser');
    const controller = new AbortController();
    bindMobileBrowserExecution(controller.signal, execution);
    let rejectStopped: (error: Error) => void = () => {};
    const stopped = new Promise<never>((_, reject) => { rejectStopped = reject; });
    const cancel = (error: Error) => { controller.abort(error); rejectStopped(error); };
    const forwardAbort = () => cancel(signal?.reason instanceof Error ? signal.reason : new Error('Stopped'));
    signal?.addEventListener('abort', forwardAbort, { once: true });
    const lifecycle = AppState.addEventListener('change', state => {
      if (state !== 'active' && !canContinueMobileBrowserWork(controller.signal)) cancel(foregroundRequired());
    });
    try {
      if (signal?.aborted) forwardAbort();
      if (AppState.currentState !== 'active' && !canContinueMobileBrowserWork(controller.signal)) cancel(foregroundRequired());
      // Native cancellation dismisses pending Vitre work. Race its promise so
      // a hidden approval cannot leave the model waiting for an absent user.
      return await Promise.race([this.browser(input, controller.signal), stopped]);
    } finally { signal?.removeEventListener('abort', forwardAbort); lifecycle.remove(); }
  }

  createSessionRunner(session: MobileCodexSession, readImage?: (reference: string) => Promise<string>, override?: import('@aglit-ai/types').ProviderModelSettings) {
    // A chat is created with the employee's provider and model but no account. Only a chat that
    // names an account (or a shared connection) overrides the employee's saved selection; the
    // rest run on that saved selection instead of failing as "account unavailable".
    const explicitChatAccount = Boolean(override?.chatEndpointId) || override?.useModelProxy === true;
    const chatAccount = explicitChatAccount && override?.chatProvider && override.chatModel ? readMobileChatModelSelection({
      provider: override.chatProvider, model: override.chatModel,
      useModelProxy: override.useModelProxy === true, connectionId: override.useModelProxy ? override.chatEndpointId || null : null,
    }) : null;
    const chatSelection = chatAccount?.engine;
    const localAccountId = chatSelection && !chatSelection.useModelProxy ? readMobileLocalAccountId(chatSelection.provider, override?.chatEndpointId) : undefined;
    if (chatSelection && !chatSelection.useModelProxy && !localAccountId) throw Error('The selected phone account is unavailable');
    const selection = () => chatSelection ?? this.modelSelection;
    const model = () => selection()?.model ?? this.configuration!.model;
    const adapter = new MobileCodexAdapter((input, signal, execution, id, riskScore) => {
      const scoped = session.workingDirectory && input.action.startsWith('files_') && 'path' in input && typeof input.path === 'string'
        ? { ...input, path: resolveWorkspacePath(input.path, this.terminal.cwd) } : input;
      return this.executeTool(scoped, signal, execution, id && session.approveTool ? (approved, approvalSignal) => session.approveTool!(id, approved, approvalSignal) : undefined, riskScore);
    }, () => {}, session, () => ({ namespace: this.storage.providerNamespace, provider: selection()?.provider ?? this.configuredProvider, model: selection()?.model ?? this.configuration?.model, proxyDeviceId: mobileModelProxyDevice(selection()), poolId: mobileModelPoolId(selection()), poolProvider: chatAccount?.poolProvider, sharedModels: this.sharedModels, reasoningEffort: override?.reasoningEffort, exactAccount: Boolean(chatSelection), localAccountId }));
    const invoke = async (signal: AbortSignal, action: (signal: AbortSignal) => Promise<string>) => {
      if (!this.configuration) throw new Error('Finish computer setup first');
      if (this.selectedProvider !== this.configuredProvider) throw new Error('Finish or cancel provider setup first');
      if (this.activeTurn || this.providerBusy) throw new Error('Another phone inference is already running');
      if (signal.aborted) throw new Error('Stopped');
      const controller = new AbortController(); this.activeTurn = controller;
      const stop = () => controller.abort();
      signal.addEventListener('abort', stop, { once: true });
      try {
        if (session.workingDirectory) {
          await this.fileWorkspace(session.workingDirectory).list(session.workingDirectory);
          if (controller.signal.aborted) throw Error('Stopped');
          this.terminal.cwd = session.workingDirectory;
        }
        return await action(controller.signal);
      }
      finally { signal.removeEventListener('abort', stop); if (this.activeTurn === controller) this.activeTurn = null; }
    };
    return {
      run: (message: string, signal: AbortSignal, clientMessageId?: string, attachments?: import('@aglit-ai/types').SessionMessageAttachment[]) => {
        session.clientMessageId = clientMessageId;
        return invoke(signal, async owned => {
          const images = await Promise.all((attachments ?? []).map(attachment => {
            if (!readImage || !attachment.sessionAssetUri) throw new Error('Chat image is unavailable');
            return readImage(attachment.sessionAssetUri);
          }));
          if (owned.aborted) throw new Error('Stopped');
          return adapter.run(message, model(), this.configuration!.assistant_name, owned, this.effectiveSystemPrompt(), images);
        });
      },
      followUp: (message: string, clientMessageId: string) => adapter.followUp(message, clientMessageId),
      prepareVoice: (signal: AbortSignal) => invoke(signal, owned => adapter.prepareVoiceThread(model(), this.configuration!.assistant_name, owned, this.effectiveSystemPrompt())),
      observeVoiceTurn: (turnId: string, signal: AbortSignal) => invoke(signal, owned => adapter.observeVoiceTurn(turnId, owned)),
      releaseVoice: () => adapter.releaseVoice(),
    };
  }

  async run(message: string, signal?: AbortSignal): Promise<string> {
    validateNativeInput(RUNTIME_API_ROUTE_DEFS.runOnDeviceComputerTurn.requestBodySchema!, { message });
    if (!message.trim()) throw new Error('Enter a message');
    if (!this.configuration) throw new Error('Finish computer setup first');
    if (this.selectedProvider !== this.configuredProvider) throw new Error('Finish or cancel provider setup first');
    if (this.activeTurn || this.providerBusy) throw new Error('A provider operation is already running');
    const controller = new AbortController(); this.activeTurn = controller;
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    try { return await this.adapter.run(message, this.configuration.model, this.configuration.assistant_name, controller.signal, this.effectiveSystemPrompt()); }
    finally { signal?.removeEventListener('abort', cancel); this.activeTurn = null; }
  }
}
