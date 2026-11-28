import {runCustomerWindowsVerification} from '../../desktop-app/electron/customer-windows-private-custody';
import {startWindowsDesktopSourceReceiver} from '../../desktop-app/controller-support/customer-windows-development-receiver';
import {getWindowsDevelopmentSourceCapability} from '../../desktop-app/controller-support/customer-windows-development-capability';
import type {WindowsSourceEnvelope} from '../../desktop-app/controller-support/customer-windows-development-contract';
// Fixed source compiled once into the native Dev Host; never supplied by a renderer.
// @ts-ignore -- fixed build alias emitted by scripts/dev.cjs.
import windowsDevelopmentEntry from 'aglit-windows-development-entry-source';
import {inspectWindowsDevelopmentProduct} from './windows-product-check';
import {purgeMergedWindowsWorktrees} from './windows-worktree-cleanup';
import {requestDevelopmentHostClose} from './windows-request-host-close';
import {createCustomerWindowsCustody} from '../../desktop-app/controller-support/customer-windows-custody';
import {createCustomerWindowsRecordStorage} from '../../desktop-app/controller-support/customer-windows-record-storage';
import {CUSTOMER_HOST_WINDOW_CSS,customerHostWindowOptions,followCustomerHostAppearance} from '../../desktop-app/controller-support/customer-host-window';
import {mountWindowsDevelopmentConsole} from './windows-console-ui';
import {developmentWindowsApplication} from './windows-local-application';
import {retireWindowsDevelopmentPackaging} from './windows-packaging-retirement';
import { app, BrowserWindow, dialog, Menu, nativeTheme, safeStorage } from 'electron';
import { randomUUID } from 'node:crypto';
import { backgroundDevelopment, boundBackgroundDevelopment, inspectDevelopmentPlatformAdapter } from './background';
import fs from 'node:fs';
import {hostDevelopmentRoot} from './profile';
import {isPrivateCustomerProfile} from '../../desktop-app/electron/customer-host-package';
import path from 'node:path';
import http from 'node:http';
import { configureWindowsDevelopment, isCustomerHostRuntime } from './windows-runtime';
import { customerMiniComputerMenu } from '../../desktop-app/controller-support/customer-mini-computer-menu';
import {createCustomerWindowsSetup} from '../../desktop-app/electron/customer-windows-setup';
import { mountCustomerWindowsFirstPartySetup } from '../../desktop-app/electron/customer-windows-setup-main';
import { mountCustomerHostSdk, type CustomerHostProductConnection } from '../../desktop-app/controller-support/customer-host-sdk';
import { CUSTOMER_HOST_CONSOLE_ORIGIN, CUSTOMER_HOST_CONSOLE_SETUP } from '../../host-setup-shared/src/contracts/customer-host-console';
import { isCustomerConsoleSignInNavigation } from '../../desktop-app/controller-support/customer-console-navigation';
import {showWindowsInstallerConsole} from './windows-installer-console';
import { windowsDevelopmentOperation, runWindowsDevelopmentOperation, resumeWindowsDevelopmentComputer } from './windows-operation';

// This entry is never admitted into a production controller bundle.
process.env.NODE_ENV = 'development';

async function start() {
  if(!app.isPackaged&&process.argv.includes('--diagnose-startup-module')&&process.argv.includes('--background')){console.log(JSON.stringify({kind:'aglit-development-module-ready-v1'}));app.exit(0);return;}
  const sharedDesktop=process.argv.includes('--shared-desktop-development');
  const sharedCapability=(process as unknown as Record<symbol,{kind:string;reportReady():void}|undefined>)[Symbol.for('aglit.native-windows-shared-development-v1')];
  if(sharedDesktop&&sharedCapability?.kind!=='aglit-native-windows-shared-development-v1')throw Error('Native registered shared development context required');
  const operation = windowsDevelopmentOperation(process.argv);
  // Explicit fresh setup exercises the CLI, including a resumed empty profile.
  // Ordinary source computers keep their renderer/API iteration adapter.
  const freshCliSetup=backgroundDevelopment&&(process.argv.includes('--cli-setup')||process.argv.includes('--new-mini-computer')||operation!==undefined);
  const accountsOnly=process.argv.includes('--accounts-only');
  if(accountsOnly&&operation)throw Error('Account settings development cannot start mini computer setup');
  console.log('Host development: admitting private profile');
  const selected = await configureWindowsDevelopment();
  console.log('Host development: profile admitted');
  if(!app.isPackaged&&process.argv.includes('--diagnose-startup-admission')&&process.argv.includes('--background')){app.exit(0);return;}
  const assertOwner = () => { if (!isCustomerHostRuntime()) throw Error('Original Windows development owner required'); };
  const commandFile=path.join(selected.profile,'development-command.json');
  let exerciseViewerRenewal=false;
  let command:'inspect-native-controls'|'inspect-cold-start-runtime'|'stop-original-development-vm'|'start-original-development-vm'|'inspect-preserved-development-software'|'retire-preserved-development-software'|'inspect-sdk-denials'|'inspect-installation-media'|'retire-installation-media'|'inspect-installation-transfer'|'inspect-runtime-fast'|'inspect-runtime'|'inspect-chat-identity'|'inspect-native-observer'|'repair-sdk-publication'|'restart-native-observer'|'restart-host'|'retire-development-packaging'|'resume-installed-desktop'|'resize-memory-four'|'purge-merged-worktrees'|undefined;
  let retirement:{sourceCommit:string;artifact:string;apply:boolean}|undefined;
  if(backgroundDevelopment&&fs.existsSync(commandFile)){
    const st=fs.lstatSync(commandFile);
    if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>256||fs.realpathSync(commandFile).toLowerCase()!==commandFile.toLowerCase())throw Error('Original development command required');
    const value=JSON.parse(fs.readFileSync(commandFile,'utf8'));
    if(value?.action==='restart-host'&&Object.keys(value).sort().join(',')==='action,checkViewerRenewal'&&value.checkViewerRenewal===true){exerciseViewerRenewal=true;}else if(value?.action==='retire-development-packaging'){
      if(Object.keys(value).sort().join(',')!=='action,apply,artifact,sourceCommit'||typeof value.apply!=='boolean'||typeof value.sourceCommit!=='string'||!/^[a-f0-9]{40}$/.test(value.sourceCommit)||typeof value.artifact!=='string'||!/^guest-(native-(custody|verifier)|hyperv-(broker-package|package)|chat-fix)-[0-9]{13}$/.test(value.artifact))throw Error('Closed development package retirement required');
      retirement={sourceCommit:value.sourceCommit,artifact:value.artifact,apply:value.apply};
    }else if(!value||Object.keys(value).join(',')!=='action'||!['inspect-native-controls','inspect-cold-start-runtime','stop-original-development-vm','start-original-development-vm','inspect-preserved-development-software','retire-preserved-development-software','inspect-sdk-denials','inspect-installation-media','retire-installation-media','inspect-installation-transfer','inspect-runtime-fast','inspect-runtime','inspect-chat-identity','inspect-native-observer','repair-sdk-publication','restart-native-observer','restart-host','resume-installed-desktop','resize-memory-four','resize-openvmm-dev','purge-merged-worktrees'].includes(value.action))throw Error('Closed development command required');
    command=value.action;fs.unlinkSync(commandFile);
  }
  if(command&&command!=='restart-host'){
    const browserData=path.join(selected.profile,'development-command-session-'+randomUUID());
    fs.mkdirSync(browserData,{mode:0o700});app.setPath('sessionData',browserData);
    // Background diagnostics must not inherit the user's one-time request to
    // show the main Host when notifying its existing instance.
    app.commandLine.removeSwitch('show-host');
    process.argv=process.argv.filter(value=>value!=='--show-host');
  }
  if(command==='restart-host'){await app.whenReady();assertOwner();const result=requestDevelopmentHostClose(selected.id) as {preserved?:boolean};fs.writeFileSync(path.join(selected.profile,'development-host-close-request-'+Date.now()+'.json'),JSON.stringify(result),{flag:'wx',mode:0o600});if(result.preserved)throw Error('Original Host close request unavailable');}
  // Private diagnostic commands already hold native profile custody. Do not
  // synchronously notify a primary window that may itself be recovering.
  let acquired=command&&command!=='restart-host'?false:app.requestSingleInstanceLock();
  if(!acquired&&command==='restart-host'){
    await app.whenReady();
    const deadline=Date.now()+90000;
    while(!acquired&&Date.now()<deadline){await new Promise(resolve=>setTimeout(resolve,500));acquired=app.requestSingleInstanceLock();}
    if(!acquired)throw Error('Original Host must close before restart');
  }
  if(!acquired){
    fs.writeFileSync(path.join(selected.profile,'development-instance-held-'+Date.now()+'.json'),JSON.stringify({kind:'host-development-instance-held-v1',pid:process.pid}),{flag:'wx',mode:0o600});
    if(command==='inspect-installation-media'||command==='retire-installation-media'){
      await app.whenReady();
      const {custody}=createCustomerWindowsCustody({profile:selected.profile,assertRuntime:assertOwner,assertConsent:async()=>{throw Error('No VM lifecycle mutation permitted');},selectWindowsImage:async()=>null});
      const result=await custody.retireDevelopmentInstallationMedia(command==='retire-installation-media').catch(error=>({state:'preserved',reason:error instanceof Error?error.message:'native-retirement-unavailable'}));
      fs.writeFileSync(path.join(selected.profile,'development-installer-retirement-'+Date.now()+'.json'),JSON.stringify(result),{flag:'wx',mode:0o600});
    }else if(command==='purge-merged-worktrees'){
      await app.whenReady();let result:object;let phase='admission';
      try{result=purgeMergedWindowsWorktrees(assertOwner,value=>{phase=value;});}catch(error){const value=error as {code?:string;message?:string};result={kind:'aglit-windows-merged-worktree-purge-v1',state:'deferred',phase,category:['ENOENT','EACCES','EPERM'].includes(value.code??'')?value.code:['Original primary repository required','Existing deploy owner preserved','Native development maintenance required'].includes(value.message??'')?value.message:'native-maintenance-unavailable'};}
      fs.writeFileSync(path.join(selected.profile,'development-worktree-purge-'+Date.now()+'.json'),JSON.stringify(result),{flag:'wx',mode:0o600});
    }else if(command==='retire-development-packaging'&&retirement){
      await app.whenReady();
      let result:object;
      try{result=retireWindowsDevelopmentPackaging(retirement,assertOwner);}catch(error){result={kind:'aglit-development-package-retirement-v1',unavailable:true,reason:error instanceof Error?error.message.slice(0,512):'native-retirement-unavailable'};}
      fs.writeFileSync(path.join(selected.profile,'development-package-retirement-'+Date.now()+'.json'),JSON.stringify(result),{flag:'wx',mode:0o600});
    }else if(command==='inspect-native-controls'||command==='inspect-cold-start-runtime'||command==='stop-original-development-vm'||command==='start-original-development-vm'||command==='inspect-preserved-development-software'||command==='retire-preserved-development-software'||command==='inspect-sdk-denials'||command==='inspect-installation-transfer'||command==='inspect-runtime-fast'||command==='inspect-runtime'||command==='inspect-chat-identity'||command==='inspect-native-observer'||command==='repair-sdk-publication'||command==='restart-native-observer'||command==='resume-installed-desktop'||command==='resize-memory-four'||command==='resize-openvmm-dev'){
      await app.whenReady();
      const inspection=createCustomerWindowsSetup({backgroundVm:false,profile:selected.profile,protectedStorage:createCustomerWindowsRecordStorage({profile:selected.profile,assertRuntime:assertOwner,encryption:safeStorage}),
        developmentApplication:developmentWindowsApplication(assertOwner),assertRuntime:assertOwner,
        assertConsent:async(action)=>{if(['inspect-native-controls','inspect-cold-start-runtime','stop-original-development-vm','start-original-development-vm'].includes(command??'')&&(action==='open-mini-computer'||action==='stop-mini-computer'))return;throw Error('Read-only development inspection required');},
        selectWindowsIso:async()=>null,openExternal:async()=>{throw Error('Read-only development inspection required');}});
      app.once('before-quit',(event:{preventDefault():void})=>{event.preventDefault();void inspection.cancelAndStop().then(()=>app.exit(0)).catch(()=>console.error('Original diagnostic VM shutdown remains unconfirmed'));});
      const result=await (command==='stop-original-development-vm'?inspection.cancelAndStop().then(()=>({state:'stopped',background:true})):command==='inspect-native-controls'?(async()=>{try{await inspection.openVm();return await inspection.readDevelopmentRuntimeDiagnostics(false,false,false,false,'native-controls');}finally{await inspection.cancelAndStop();}})():command==='inspect-cold-start-runtime'?(async()=>{let startupFailure=false;try{try{await inspection.openVm();}catch{startupFailure=true;}return {...await inspection.readDevelopmentRuntimeDiagnostics(false,false,false,false,'runtime-fast'),startupFailure};}finally{await inspection.cancelAndStop();}})():command==='start-original-development-vm'?inspection.openVm().then(()=>({state:'started',background:true})):command==='inspect-preserved-development-software'||command==='retire-preserved-development-software'?inspection.retireDevelopmentSoftware(command==='retire-preserved-development-software'):(command==='resize-memory-four'||command==='resize-openvmm-dev')?(async()=>{if(command==='resize-openvmm-dev'&&!fs.existsSync(path.join(selected.profile,'customer-windows-openvmm-v1','settings.json')))throw Error('Original OpenVMM development profile required');const before=await inspection.readResources();if(!before.stopped)throw Error('Stopped original development VM required');return{kind:'aglit-development-memory-resize-v1',before:before.values,after:await inspection.saveResources({...before.values,...(command==='resize-openvmm-dev'?{cpuCount:4,memoryMiB:8192}:{memoryMiB:4096})})};})():command==='restart-native-observer'?inspection.restartDevelopmentObserver():command==='resume-installed-desktop'?inspection.resumeDevelopmentDesktop():inspection.readDevelopmentRuntimeDiagnostics(command==='inspect-chat-identity'||command==='inspect-native-observer'||command==='repair-sdk-publication',command==='inspect-native-observer',command==='repair-sdk-publication',command==='inspect-sdk-denials',command==='inspect-installation-transfer'?'transfer':command==='inspect-runtime-fast'?'runtime-fast':'complete')).catch(error=>({kind:'aglit-development-runtime-diagnostic-v1',unavailable:true,...(error instanceof Error&&/^Guest provisioning program failed [A-Za-z]+Exception:[0-9]+:guard-?[0-9]+$/.test(error.message)?{failure:error.message}:{})}));
      fs.writeFileSync(path.join(selected.profile,(['resize-memory-four','resize-openvmm-dev'].includes(command)?'development-memory-resize-':command==='restart-native-observer'?'development-observer-restart-':command==='resume-installed-desktop'?'development-desktop-resume-':'development-runtime-diagnostic-')+Date.now()+'.json'),JSON.stringify(result),{flag:'wx',mode:0o600});
    }
    app.exit(0);return;
  }
  const at = process.argv.indexOf('--resources'), resources = process.argv[at + 1];
  if (at < 0 || !resources || !path.isAbsolute(resources)) throw Error('Native development resources required');
  const page = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Aglit Mini Computer Development</title><link rel="stylesheet" href="/setup.css"><script defer src="/setup.js"></script></head><body><div id="root" data-account-settings="'+(accountsOnly||process.argv.includes('--inspect-product'))+'"></div></body></html>';
  const server = http.createServer((request, response) => {
    const asset = request.method === 'GET' && new Map([['/setup.js', ['setup.js', 'application/javascript']], ['/setup.css', ['setup.css', 'text/css']]]).get(request.url ?? '');
    response.setHeader('cache-control', 'no-store');
    response.setHeader('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    if (request.method === 'GET' && request.url === '/setup/local-employee') { response.setHeader('content-type', 'text/html'); response.end(page); return; }
    if (!asset) { response.writeHead(404); response.end(); return; }
    response.setHeader('content-type', asset[1]);
    fs.createReadStream(path.join(__dirname, asset[0])).on('error', () => response.destroy()).pipe(response);
  });
  server.headersTimeout = 10000; server.requestTimeout = 15000;
  await app.whenReady(); assertOwner();
  console.log('Host development: native app ready');
  let encryptionProbe = false;
  if (safeStorage.isEncryptionAvailable()) {
    const sample = randomUUID();
    let bytes: Buffer | undefined;
    try { bytes = safeStorage.encryptString(sample); encryptionProbe = safeStorage.decryptString(bytes) === sample; }
    catch { /* Closed status only. */ }
    finally { bytes?.fill(0); }
  }
  fs.writeFileSync(path.join(selected.profile, 'development-preflight-' + Date.now() + '.json'), JSON.stringify({
    kind: 'aglit-host-development-preflight-v1', profileAdmitted: true, encryptionAvailable: safeStorage.isEncryptionAvailable(), encryptionProbe,
  }), { flag: 'wx', mode: 0o600 });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address(); if (!address || typeof address === 'string') throw Error('Local development UI unavailable');
  const origin = `http://127.0.0.1:${address.port}`, entry = origin + '/setup/local-employee';
  const registeredIcon=path.join(path.dirname(process.execPath),'..','assets','Square44x44Logo.targetsize-256_altform-unplated.png');
  const icon=fs.existsSync(registeredIcon)?registeredIcon:path.resolve(__dirname,'../../../assets/icons/windows-icon-256x256.png');
  const window = new BrowserWindow({ title: 'Aglit Mini Computer Development', ...customerHostWindowOptions(process.platform,nativeTheme.shouldUseDarkColors), icon, show: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  followCustomerHostAppearance(window,nativeTheme,process.platform);
  window.webContents.on('dom-ready',()=>{void window.webContents.insertCSS(CUSTOMER_HOST_WINDOW_CSS).catch(()=>console.warn('Native window header unavailable'));});
  if(!accountsOnly&&!sharedDesktop)await mountWindowsDevelopmentConsole(window.webContents,assertOwner);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
  let product: CustomerHostProductConnection | undefined;
  let connectedOnce = false;
  window.webContents.on('will-navigate', (event, target) => {
    try { if (target !== entry && new URL(target).origin !== CUSTOMER_HOST_CONSOLE_ORIGIN &&
        (!product || new URL(target).origin !== new URL(product.url).origin) &&
        !isCustomerConsoleSignInNavigation(window.webContents.getURL(), target)) event.preventDefault(); }
    catch { event.preventDefault(); }
  });
  const developmentArgs=[path.join(__dirname,'main.cjs'),'--resources',resources,...(backgroundDevelopment?['--background','--duration-ms','3600000']:[]),...(process.argv.includes('--show-host')?['--show-host']:[]),...(process.argv.includes('--remote-debugging-port=0')?['--remote-debugging-port=0','--remote-debugging-address=127.0.0.1']:[])];
  const sourceCancellation=new AbortController();
  let sourceReceiver:ReturnType<typeof startWindowsDesktopSourceReceiver>;
  const developmentSource=!freshCliSetup&&sharedDesktop&&getWindowsDevelopmentSourceCapability()?{
    loader:windowsDevelopmentEntry,
    envelope:async():Promise<WindowsSourceEnvelope>=>{
      const base=path.join(path.dirname(hostDevelopmentRoot()),'windows-store-development','desktop-shell');
      const verifyDirectory=async(directory:string)=>{
        const result=await runCustomerWindowsVerification(String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$i=Get-Item -LiteralPath $r.path -Force;$a=Get-Acl -LiteralPath $r.path;if(!$i.PSIsContainer -or ($i.Attributes -band [IO.FileAttributes]::ReparsePoint) -or !$a.AreAccessRulesProtected -or $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Private source directory required'};foreach($rule in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private source directory required'}};[Console]::Write('private')`,{path:directory});
        if(result!=='private'||fs.realpathSync.native(directory).toLowerCase()!==directory.toLowerCase())throw Error('Private native Dev envelope required');
      };
      await verifyDirectory(base);
      const file=path.join(base,'envelope.json'),st=fs.lstatSync(file);
      if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size<1||st.size>65536||fs.realpathSync.native(file).toLowerCase()!==file.toLowerCase())throw Error('Fixed native Dev envelope required');
      const v=JSON.parse(fs.readFileSync(file,'utf8'));
      if(!v||Object.keys(v).sort().join(',')!=='archivePath,bytes,electronVersion,executable,files,kind,nodeModuleVersion,sha256'||v.kind!=='aglit-windows-dev-native-envelope-v1'||v.executable!=='electron.exe'||!/^\d+\.\d+\.\d+$/.test(v.electronVersion)||!/^\d{2,4}$/.test(v.nodeModuleVersion)||!Number.isSafeInteger(v.bytes)||v.bytes<1||v.bytes>1024**3||!/^[a-f0-9]{64}$/.test(v.sha256)||!Array.isArray(v.files)||v.files.length<10||v.files.length>500)throw Error('Closed native Dev envelope required');
      if(typeof v.archivePath!=='string'||path.dirname(path.dirname(v.archivePath)).toLowerCase()!==base.toLowerCase()||!/^[a-f0-9]{64}$/.test(path.basename(path.dirname(v.archivePath)))||path.basename(v.archivePath)!=='native.zip')throw Error('Original native Dev envelope path required');
      await verifyDirectory(path.dirname(v.archivePath));return v;
    },
    waitForReady:async(owner:Parameters<NonNullable<typeof sourceReceiver>['waitForReady']>[0],signal:AbortSignal)=>{
      if(!sourceReceiver)throw Error('Native Windows source receiver unavailable');
      await sourceReceiver.waitForReady(owner,signal);
    }
  }:undefined;
  const setup = mountCustomerWindowsFirstPartySetup({...(developmentSource?{developmentSource}:{}),backgroundVm:backgroundDevelopment,developmentArgs,developmentRenewalCheck:exerciseViewerRenewal,...(freshCliSetup?{}:{developmentApplication:developmentWindowsApplication(assertOwner)}), window: () => window, origin,
    ...(backgroundDevelopment && process.argv.some(value=>value.startsWith('--allow-test-account-copy=')) ? {
      developmentImportConsent:async(providers:readonly string[],vmId:string)=>{
        assertOwner();
        const consent=process.argv.filter(value=>value.startsWith('--allow-test-account-copy='));
        if(app.isPackaged || consent.length!==1 || consent[0]!=='--allow-test-account-copy='+vmId || providers.length!==1 || providers[0]!=='codex')throw Error('This test account copy was not approved');
        // Accounts independently reprove live physical ownership and enrolled VM
        // before and after this CLI consent; this value grants no guest access.
      },
    }:{}),
    ...(operation?.media === 'downloaded' ? { developmentWindowsIso: path.join(resources, 'Windows11-26H2-English-x64.iso') } : {}),
    onGuestReady: async (connection,reconnecting) => { assertOwner();
      // Native VM controls already hold the setup transaction. A later reopen
      // keeps its installed Desktop even if another build was sealed meanwhile.
      product = sharedDesktop || reconnecting || connectedOnce ? connection : await setup.refreshDevelopmentProductUi(connection);
      connectedOnce = true;
      if(!reconnecting||new URL(window.webContents.getURL()).origin!==CUSTOMER_HOST_CONSOLE_ORIGIN)await window.loadURL(CUSTOMER_HOST_CONSOLE_SETUP); return product; },
    onGuestDisconnected: async () => { product = undefined; },
  });
  if(developmentSource)sourceReceiver=startWindowsDesktopSourceReceiver({signal:sourceCancellation.signal,resolveOriginalGuest:()=>setup.originalDevelopmentGuest()});
  console.log('Host development: native setup mounted');
  if(sharedDesktop)sharedCapability!.reportReady();
  const sdk = mountCustomerHostSdk({ profile: selected.profile, window: () => window, assertOwner: async () => assertOwner(),
    identity:async connection=>{assertOwner();if(connection!==product||!product?.isLive?.()||!product.nativeIdentity)throw Error('Original native customer chat connection required');return product.nativeIdentity;},
    currentConnection: () => product ?? null, connection: async () => product?.isLive?.() ? product : null,
    state: () => product?.isLive?.() ? 'ready' : 'setup',
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Mini computers', submenu: customerMiniComputerMenu({ ...selected, current: selected.id, assertOwner,
      developmentArgs }) },
    { label: 'Mini computer', submenu: [{ label: 'Setup and settings', click: () => { void window.loadURL(entry); } },
      {label:'Open Windows setup',click:()=>{void (async()=>{assertOwner();await setup.openDevelopmentWindowsSetup();})().catch(()=>{if(sourceCancellation.signal.aborted||window.isDestroyed())return;console.warn('Source Windows setup unavailable');});}},
      {label:'View Windows setup (read only)',click:()=>{void (async()=>{assertOwner();const context=await setup.developmentInstallerConsole();await showWindowsInstallerConsole(window,context);})().catch(error=>{if(sourceCancellation.signal.aborted||window.isDestroyed()||error?.code==='AGLIT_INSTALLER_VIEW_CANCELLED')return;console.warn('Source Windows setup view unavailable');dialog.showErrorBox('Windows setup view unavailable','Keep this source mini computer running before opening its setup view.');});}},
      { role: 'quit' }] },
    { role: 'editMenu' }, { role: 'windowMenu' },
  ]));
  window.setAutoHideMenuBar(true);window.setMenuBarVisibility(false);
  app.on('second-instance', () => { window.show(); window.focus(); });
  let quitting = false, closing = false;
  app.on('before-quit', event => {
    if (quitting) return;
    event.preventDefault(); if (closing) return; closing = true;
    void (async () => {
      sourceCancellation.abort();await sourceReceiver?.close();
      if(!accountsOnly)await setup.stopOriginalVm();
      sdk.dispose(); setup.dispose(); server.close();
      quitting = true; app.quit();
    })().catch(() => { closing = false; console.error('Owned mini computer cleanup remains unconfirmed'); dialog.showErrorBox('Mini computer cleanup could not finish', 'Keep development open and stop this mini computer through its native controls before quitting.'); });
  });
  window.on('close', event => { if (!quitting) { event.preventDefault(); app.quit(); } });
  app.on('window-all-closed', () => app.quit());
  boundBackgroundDevelopment(window, selected.profile, entry);
  await window.loadURL(entry);
  window.show(); window.focus();
  console.log(JSON.stringify({kind:'aglit-development-window-v1',visible:window.isVisible()}));
  if(!operation)void inspectDevelopmentPlatformAdapter(setup.platformAdapter, window, selected.profile);
  if (operation) void runWindowsDevelopmentOperation(window, selected.profile, entry, operation);
  if (process.argv.includes('--inspect-product')) void inspectWindowsDevelopmentProduct(window, selected.profile, entry,
    process.argv.includes('--refresh-development-application') ? async () => {
      const current=product;if(!current?.isLive?.())throw Error('Original live development connection required');
      product=await setup.refreshDevelopmentProductUi(current);
      await window.loadURL(CUSTOMER_HOST_CONSOLE_SETUP);
    } : undefined,process.argv.includes('--inspect-native-tabs')?()=>setup.readDevelopmentRuntimeDiagnostics(false,'native-tabs'):undefined).finally(() => console.log('Bounded product check finished; the development Host remains visible until closed or its timer expires'));
  else if (process.argv.includes('--resume-mini-computer')) void resumeWindowsDevelopmentComputer(window, selected.profile, entry).then(async()=>{
    if(process.argv.includes('--inspect-native-tabs')){
      const result=await setup.readDevelopmentRuntimeDiagnostics(false,'native-tabs').catch(()=>({kind:'aglit-native-tab-inspection-v1',unavailable:true}));
      fs.writeFileSync(path.join(selected.profile,'development-native-tabs-'+Date.now()+'.json'),JSON.stringify(result),{flag:'wx',mode:0o600});
    }
  });
}
void start().catch(error => {
  const known = ['Original private development profile required','Fixed development verifier source required','Native development verifier required','Live native development profile verification failed','Native Windows verification failed', 'Native Windows verification unavailable', 'Native Windows runtime required', 'Canonical private Windows directory required', 'Private custody directory required', 'Original private Host profile required', 'Original Windows development owner required'];
  const failure = { kind: 'host-development-startup-failure', category: known.includes(error?.message) ? error.message : 'native-startup-unavailable', nativeCode: ['ENOENT','EPERM','EACCES','EINVAL'].includes(error?.code) ? error.code : null };
  console.error(JSON.stringify(failure));
  try { const root=hostDevelopmentRoot(); if(isPrivateCustomerProfile(root))fs.writeFileSync(path.join(root,'development-startup-failure-'+Date.now()+'.json'),JSON.stringify(failure),{flag:'wx',mode:0o600}); } catch { /* Preserve native admission failure. */ }
  dialog.showErrorBox('Local development unavailable', 'Windows Host development could not start. Existing mini computers are preserved.'); app.exit(1);
});
