import path from 'node:path';
import { execFile } from 'node:child_process';
import { inspectCustomerHostPlatform, type CustomerHostPlatform } from './customer-host-platform';
import { CustomerWindowsGuestCustody, runCustomerWindowsVerification } from './customer-windows-guest-custody';
import { readCustomerWindowsNativeFacts, openCustomerWindowsFeatures } from './customer-windows-native';
import {createCustomerWindowsAccounts} from './customer-windows-accounts';
import { acquireCustomerWindowsEngine, CUSTOMER_WINDOWS_DOWNLOAD_URL, CUSTOMER_WINDOWS_ISO_SHA256, CUSTOMER_VBOX_WINDOWS } from './customer-windows-acquisition';

export interface CustomerWindowsSetupState {
  platform: CustomerHostPlatform;
  engine: 'missing' | 'ready' | 'verification-unavailable';
  vm: {state:'new'|'creating'|'setup';vmId?:string;runtime?:'running'|'stopped'};
  configurationAvailable: false;
}
export interface CustomerWindowsSetupDependencies {
  profile: string;
  accounts?:ReturnType<typeof createCustomerWindowsAccounts>;
  assertRuntime(): void;
  assertConsent(action:'install-mini-computer-engine'|'prepare-windows'|'create-mini-computer'|'open-mini-computer'|'stop-mini-computer',vmId?:string):Promise<void>;
  selectWindowsIso(): Promise<string|null>;
  /** Native shell.openPath, called solely with a publisher/hash-verified target. */
  launchVendorInstaller(file:string):Promise<void>;
  /** Native shell.openExternal, only this factory's fixed Microsoft HTTPS page. */
  openExternal(url:string):Promise<void>;
  onDownloadProgress?(downloadedBytes:number):void;
}
const engineInspectionScript = String.raw`
$ErrorActionPreference='Stop'
$p=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'Oracle\VirtualBox\VBoxManage.exe'
if (!(Test-Path -LiteralPath $p)) { [Console]::Write('missing'); exit 0 }
$sig=Get-AuthenticodeSignature -LiteralPath $p
if ((Get-Item -LiteralPath $p).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Installed engine required' }
if ($sig.Status -ne 'Valid' -or !$sig.SignerCertificate -or $sig.SignerCertificate.Subject -notmatch '(^|,\s*)O=(Oracle Corporation|"Oracle America, Inc\.")(,|$)') { throw 'Oracle publisher required' }
[Console]::Write($p)
`;
/** Root mounts this only behind first-party native IPC, not public account APIs. */
export function createCustomerWindowsSetup(deps:CustomerWindowsSetupDependencies) {
  let owner: {sid:string;hostBinding:string}|undefined;
  let operation:AbortController|undefined;
  const live = async () => {
    deps.assertRuntime();
    const facts = await readCustomerWindowsNativeFacts();
    if (owner && (owner.sid !== facts.sid || owner.hostBinding !== facts.hostBinding)) throw new Error('Original Windows user and physical computer required');
    owner ??= {sid:facts.sid,hostBinding:facts.hostBinding};
    return facts;
  };
  const custody = new CustomerWindowsGuestCustody({profile:deps.profile,assertRuntime:() => {deps.assertRuntime();if(operation?.signal.aborted)throw new Error('Mini computer setup cancelled');},
    assertConsent:(action,vmId) => deps.assertConsent(action,vmId),
    selectWindowsImage: async () => {
      await live();
      const file = await deps.selectWindowsIso();
      return file ? {path:file,sha256:CUSTOMER_WINDOWS_ISO_SHA256} : null;
    }});
  const engineState = async ():Promise<CustomerWindowsSetupState['engine']> => {
    try {
      const facts = await live();
      const result = await runCustomerWindowsVerification(engineInspectionScript);
      if (result === 'missing') return 'missing';
      const expected = path.win32.join(facts.programFiles,'Oracle','VirtualBox','VBoxManage.exe');
      if (result.toLowerCase() !== expected.toLowerCase()) return 'verification-unavailable';
      const version = await new Promise<string>((resolve,reject) => execFile(result,['--version'],
        {timeout:8000,maxBuffer:1024,windowsHide:true},(error,stdout) => error ? reject(new Error('Engine unavailable')) : resolve(String(stdout).trim())));
      return version === `${CUSTOMER_VBOX_WINDOWS.version}r${CUSTOMER_VBOX_WINDOWS.revision}` ? 'ready' : 'verification-unavailable';
    } catch { return 'verification-unavailable'; }
  };
  const exclusive = async <T>(action:(signal:AbortSignal)=>Promise<T>):Promise<T> => {
    if (operation) throw new Error('Mini computer setup is already active');
    const current = new AbortController(); operation = current;
    try { await live(); return await action(current.signal); }
    finally { if (operation === current) operation = undefined; }
  };
  return {
    async getState():Promise<CustomerWindowsSetupState> {
      await live();
      const platform = await inspectCustomerHostPlatform();
      const engine = await engineState();
      const admitted = platform.supported && platform.os === 'windows' && platform.preparation === 'ready' && engine === 'ready';
      return {platform,engine,vm:admitted ? await custody.inspect() : await custody.savedState(),configurationAvailable:false};
    },
    detectAccounts:async () => {
      await live();
      if (!deps.accounts) return (['codex','claude','grok','gemini'] as const).map(provider=>({provider,status:'unavailable' as const}));
      return deps.accounts.detect();
    },
    importSelectedProviders:(selected:readonly ('codex'|'claude'|'grok'|'gemini')[]) => exclusive(async signal => {
      if(!deps.accounts) throw new Error('Native protected provider accounts unavailable');
      const saved=await custody.savedState();
      if(saved.state!=='setup'||!saved.vmId) throw new Error('Owned mini computer setup required');
      // The account adapter independently proves a real enrolled guest, not this setup-only VM record.
      return deps.accounts.importSelected(selected,saved.vmId,signal);
    }),
    prepareWindows:() => exclusive(async () => openCustomerWindowsFeatures(() => deps.assertConsent('prepare-windows'))),
    installEngine:() => exclusive(async signal => {
      await deps.assertConsent('install-mini-computer-engine');
      const file = await acquireCustomerWindowsEngine({profile:deps.profile,assertRuntime:() => {deps.assertRuntime();if(operation?.signal.aborted)throw new Error('Mini computer setup cancelled');},
        assertLive:async () => { await live(); },signal,progress:deps.onDownloadProgress});
      await live(); if (signal.aborted) throw new Error('Mini computer setup cancelled');
      await deps.launchVendorInstaller(file);
      // The OS/vendor installer owns visible UAC/driver prompts. This is not an installation receipt.
    }),
    openWindowsDownload: async () => { await live(); await deps.openExternal(CUSTOMER_WINDOWS_DOWNLOAD_URL); },
    createVm:() => exclusive(async () => { if (await engineState() !== 'ready') throw new Error('Install the verified mini computer engine first'); return custody.create(); }),
    openVm:() => exclusive(async () => custody.open()),
    stopVm:() => exclusive(async () => custody.stop()),
    cancel:() => { operation?.abort(); },
  };
}
