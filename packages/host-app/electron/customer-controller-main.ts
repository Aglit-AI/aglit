import {isCustomerHostDevelopmentVmSettingsEntry} from '../../host-setup-shared/src/contracts/customer-host-console';
import {recordCustomerWindowsReconnectFailure} from './customer-windows-reconnect-diagnostics';
import {getMacDevelopmentSourceCapability,resumeMacDevelopmentSourceAfterQuitVeto} from './customer-mac-development-capability';
import {startCustomerDesktopSourceReceiver} from './customer-desktop-source-receiver';
import {ensureCustomerDesktopDevelopmentRuntime} from './customer-desktop-development-runtime';
import { mountCustomerMacStoreBilling } from './customer-mac-store-billing';
import { createCustomerHostBeforeRequest } from './customer-host-before-request';
import { customerWindowsConsommeMedia } from './customer-windows-consomme-media';
import { customerWindowsOriginalSourceSelector, createCustomerWindowsOriginalSourceReceiver } from './customer-windows-original-source-receiver';
import {customerHostVmResourceAssets} from './customer-host-vm-resources-page';
import {captureCustomerHostStreamDiagnostics} from './customer-host-stream-diagnostics';
import {customerHostWindowArguments} from '../../host-setup-shared/src/contracts/customer-host-window-actions';
import { installedCustomerDevelopmentGuestBaseline } from './customer-development-guest-baseline';
import { admitCustomerMacStoreRuntime, isCustomerMacStoreRuntime, type AdmittedMacStoreRuntime } from './customer-mac-store-runtime';
import { mountCustomerWindowsStoreBilling } from './customer-windows-store-billing';
import {customerMiniComputerRoot} from './customer-mini-computers';
import {runCustomerPublicQualification} from './customer-public-qualification-driver';
import {closeCustomerHostVm,type CustomerHostVmCloseIntent } from '../../host-setup-shared/src/contracts/customer-host-vm-lifecycle';
import {createPublicReleaseSelection} from '../../../scripts/deploy/public-release-selection.cjs';
import {mountCustomerHostPipelineLifecycle} from './customer-host-pipeline-lifecycle';
import { customerMiniComputerArgument } from '../../host-setup-shared/src/contracts/customer-mini-computers';
import { customerMiniComputerMenu } from './customer-mini-computer-menu';
import { CUSTOMER_HOST_PROFILE_NAME } from './customer-host-package';
import {vendorWarmCanonical} from './customer-vendor-host-warm';
import {customerPublicReleaseCheckArgument} from '../../host-setup-shared/src/contracts/customer-public-release-check';
import {prepareWindowsReleaseCheckClient,mountWindowsReleaseCheck} from './customer-windows-release-check';
import {startHostReleasePolling} from './customer-host-release-updater';
import { startCustomerHostVmControl } from './customer-host-vm-control';
import { createCustomerHostVmControlJournal } from './customer-host-vm-control-journal';
import { ensureCustomerWindowsPrivateDirectory } from './customer-windows-guest-custody';
import {applyPublicHostRelease} from './customer-host-public-apply';
import {launchCurrentHostGeneration,prepareHostGenerationStandby} from './customer-host-generation-handoff';
import {hostConsoleAccount,hostConsoleSession} from './customer-host-generation-session';
import {generationHash} from './customer-host-generation-native';
import {CUSTOMER_HOST_WINDOW_CSS,customerHostWindowOptions} from './customer-host-window';
import { isManagedExistingVmPackage } from './customer-host-package';
import { isCustomerVendorPackage } from './customer-mac-vendor-contract';
import {createCustomerHostBridgeAudit} from './customer-host-bridge-audit';
import {createCustomerDownloadObserver} from './customer-download-observer';
import {createHash,randomUUID} from 'node:crypto';
import { mountCustomerHostSdk, type CustomerHostProductConnection } from './customer-host-sdk';
import { readCustomerWindowsNativeFacts, readCustomerWindowsNativeOwner, closeCustomerWindowsNativeOwnerVerifier } from './customer-windows-native';
import { isPrivateCustomerProfile } from './customer-host-package';
import { openCustomerManagedWindowsProductUi } from './customer-windows-managed-guest-ui';
import { createCustomerLocalOsOwner } from './customer-local-os-owner';
import { CUSTOMER_HOST_CONSOLE_ORIGIN, CUSTOMER_HOST_CONSOLE_SETUP, customerHostLocalVmSettingsEntry, isCustomerHostLocalVmSettingsEntry } from '../../host-setup-shared/src/contracts/customer-host-console';
import { isCustomerConsoleSignInNavigation } from './customer-console-navigation';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { app, BrowserWindow, dialog, Menu, powerMonitor, ipcMain, systemPreferences } from 'electron';
import { createCustomerHostComputers } from './customer-host-computers';
import { openCustomerMacComputerContext, type CustomerMacComputerContext } from './customer-mac-computer-context';
import { openCustomerWindowsComputerContext, type CustomerWindowsComputerContext } from './customer-windows-computer-context';
import { parseCustomerHostComputersRequest } from '../../host-setup-shared/src/contracts/customer-host-computers';
import { configureCustomerHostProfile, customerHostNamespace, isCustomerControllerPackage, customerWindowsStoreMode, prepareWindowsCustomerProfileVerifier } from './customer-host-package';
import { isCustomerHostRuntime } from './customer-host-runtime';
import { createCustomerControllerStorage } from './customer-controller-storage';
import { prepareCustomerControllerStorage } from './customer-controller-storage-preparation';
import { mountCustomerControllerAccounts } from './customer-controller-accounts';
import { mountCustomerSetup } from './customer-setup-main';
import { mountCustomerWindowsFirstPartySetup } from './customer-windows-setup-main';
import { assertCustomerWindowsGuestUiRelaysClosed } from './customer-windows-guest-ui-native';
import { startCustomerGuestModelSelection } from './customer-guest-model-selection';
import { LocalMacGuestController } from './local-mac-guest';
import { ManagedMacGuestAuthority } from './customer-managed-mac-adoption';
import { createManagedViewerRecovery } from './customer-managed-viewer-recovery';
import { readCustomerManagedWindowsHyperV, detachCustomerManagedWindowsHyperVViewers } from './customer-windows-managed-hyperv';
import {readCustomerManagedWindowsEnrollment,customerManagedWindowsVBoxCustody,assertCustomerManagedWindowsVBoxBindingsClosed} from './customer-windows-managed-vbox';
import {managedWindowsEmployeeRestoreArgument,restoreManagedWindowsEmployee} from './customer-windows-employee-restore';
import {managedWindowsEmployeePrepareArgument,prepareManagedWindowsEmployee} from './customer-windows-managed-factory';
import {assertCustomerManagedWindowsFactoryPlansClosed} from './customer-windows-managed-factory-plan';
import {CustomerWindowsGuestRuntime} from './customer-windows-guest-runtime';
import {verifyManagedWindowsPublicRelease} from './customer-windows-managed-release';
import {assertManagedWindowsVBoxPinsClosed} from './customer-windows-managed-vbox-bridge';
import {assertManagedWindowsVBoxRelaysClosed} from './customer-windows-managed-guest-ui';
import {safeStorage} from 'electron';
import { mountCustomerHostUpdateCustody } from './customer-host-update-custody';
import type { CustomerGuestAuthority } from './customer-mac-guest-provisioning';

let startupPhase = 'package-admission', startupFailureRecorded = false;
const startupFailureCodes = Object.freeze({
  'package-admission': 'HOST_STARTUP_PACKAGE_ADMISSION',
  'private-profile': 'HOST_STARTUP_PRIVATE_PROFILE',
  'native-ready': 'HOST_STARTUP_NATIVE_READY',
  'managed-enrollment': 'HOST_STARTUP_MANAGED_ENROLLMENT',
  'windows-original-vm-inspection': 'HOST_STARTUP_WINDOWS_ORIGINAL_VM_INSPECTION',
  'windows-guest-authorization': 'HOST_STARTUP_WINDOWS_GUEST_AUTHORIZATION',
  'windows-existing-vm-consent': 'HOST_STARTUP_WINDOWS_EXISTING_VM_CONSENT',
  'console-presentation': 'HOST_STARTUP_CONSOLE_PRESENTATION',
  'windows-native-host-identity': 'HOST_STARTUP_WINDOWS_NATIVE_HOST_IDENTITY',
  'local-os-owner': 'HOST_STARTUP_LOCAL_OS_OWNER',
  'native-sdk-mount': 'HOST_STARTUP_NATIVE_SDK_MOUNT',
  'guest-connection': 'HOST_STARTUP_GUEST_CONNECTION',
  'customer-storage-preparation': 'HOST_STARTUP_CUSTOMER_STORAGE_PREPARATION',
  'customer-storage-admission': 'HOST_STARTUP_CUSTOMER_STORAGE_ADMISSION',
  'native-update-owner': 'HOST_STARTUP_NATIVE_UPDATE_OWNER',
});
type StartupFailureCode = (typeof startupFailureCodes)[keyof typeof startupFailureCodes] | 'HOST_STARTUP_UNKNOWN';
function publicStartupFailureCode(): StartupFailureCode {
  return Object.hasOwn(startupFailureCodes,startupPhase) ? startupFailureCodes[startupPhase as keyof typeof startupFailureCodes] : 'HOST_STARTUP_UNKNOWN';
}
const startupFailureMessages: Record<StartupFailureCode,string> = {
  HOST_STARTUP_PACKAGE_ADMISSION: 'Aglit couldn’t verify its installation. Install the latest official Aglit app, then try again.',
  HOST_STARTUP_PRIVATE_PROFILE: 'Aglit couldn’t open its saved setup. Reopen Aglit and try again. Contact support if this continues.',
  HOST_STARTUP_NATIVE_READY: 'Aglit couldn’t start its system components. Reopen Aglit and try again.',
  HOST_STARTUP_MANAGED_ENROLLMENT: 'Aglit couldn’t verify this mini computer’s enrollment. Its saved setup is preserved. Contact support to reconnect it.',
  HOST_STARTUP_WINDOWS_ORIGINAL_VM_INSPECTION: 'Aglit couldn’t check your existing mini computer. Reopen Aglit and try again.',
  HOST_STARTUP_WINDOWS_GUEST_AUTHORIZATION: 'Aglit couldn’t verify access to your mini computer. Reopen Aglit and try again.',
  HOST_STARTUP_WINDOWS_EXISTING_VM_CONSENT: 'Aglit couldn’t confirm access to your existing mini computer. Reopen setup to continue.',
  HOST_STARTUP_CONSOLE_PRESENTATION: 'Aglit couldn’t open its setup window. Reopen Aglit and try again.',
  HOST_STARTUP_WINDOWS_NATIVE_HOST_IDENTITY: 'Aglit couldn’t verify this PC. Reopen Aglit and try again.',
  HOST_STARTUP_LOCAL_OS_OWNER: 'Aglit couldn’t verify your computer account. Reopen Aglit from your signed-in account.',
  HOST_STARTUP_NATIVE_SDK_MOUNT: 'Aglit couldn’t connect its local controls. Reopen Aglit and try again.',
  HOST_STARTUP_GUEST_CONNECTION: 'Aglit couldn’t connect to your mini computer. Reopen Aglit to reconnect. Your mini computer is preserved.',
  HOST_STARTUP_CUSTOMER_STORAGE_PREPARATION: 'Aglit couldn’t prepare its saved setup. Reopen Aglit and try again. Existing data is preserved.',
  HOST_STARTUP_CUSTOMER_STORAGE_ADMISSION: 'Aglit couldn’t verify its saved setup. Existing data is preserved. Contact support to recover setup.',
  HOST_STARTUP_NATIVE_UPDATE_OWNER: 'Aglit couldn’t verify its app update. Reopen Aglit and try again.',
  HOST_STARTUP_UNKNOWN: 'Aglit couldn’t open setup. Reopen Aglit and try again. Contact support if this continues.',
};

const retryOccurrence = randomUUID();
let retrySequence = 0;
async function recordStartupFailure(error: unknown, retry = false) {
  if (!retry) { if (startupFailureRecorded) return; startupFailureRecorded = true; }
  const failure = error as { name?: unknown; code?: unknown; message?: unknown; sshExitCode?: unknown; sshSignal?: unknown; sshTermination?: unknown; sshStderrCategory?: unknown; sshNetworkFailure?: unknown } | null;
  const classes = ['Error','TypeError','ReferenceError','SyntaxError','AggregateError'];
  const codes = ['EACCES','EPERM','ENOENT','EAGAIN','EMFILE','ENFILE','ENOMEM','EINVAL','ABORT_ERR','EEXIST','EADDRINUSE','ENAMETOOLONG','ETIMEDOUT','ECONNREFUSED','EHOSTUNREACH','ENETUNREACH','EHOSTDOWN','ENETDOWN','EPIPE','ENOBUFS','AGLIT_CUSTOMER_PROFILE_DENIED','ERR_ABORTED','ERR_FAILED','ERR_NAME_NOT_RESOLVED','ERR_CONNECTION_REFUSED','ERR_CONNECTION_RESET','ERR_CERT_AUTHORITY_INVALID','ERR_TIMED_OUT'];
  const messages = ['Installed customer controller required','Original private controller profile required','Native controller ownership changed','This signed host artifact requires existing administrator-enrolled original VM','Original private host profile required','Native profile ownership changed','Local owner directory must be private and owned','Local owner identity must be private and owned','Invalid local owner identity','Invalid native local OS principal','Native runtime is not a recognized physical Mac','Native physical-host binding unavailable','Original managed host native verification failed','Existing official Tart application required for managed adoption','Original managed enrollment custody required','Managed host enrollment revoked','Original managed VM configuration changed','Original managed guest network connection unavailable','Managed device identity verification failed','Guest local viewer credential unavailable','Authenticated guest SSH connection failed','Guest API did not become healthy','Native adopted host update handoff unavailable','Customer profile initialization denied','Native Windows verification failed','Native Windows verification unavailable','Windows capability verification unavailable','Invalid native Windows capability result','Closed original managed host enrollment required','Original signed guest UI authorization unavailable','Existing authenticated guest transport must be administratively enrolled','Registered original guest public key required','Closed existing guest SSH enrollment required'];
  messages.push('Original managed VM directory alias changed','Original canonical managed VM directory required','Original managed VM directory custody changed','Start the original managed VM before opening its desktop','Original managed VM private address unavailable','Guest does not possess the registered managed device identity');
  messages.push('Earlier app data is preserved; explicit controller preparation is required','Setup preparation cancelled; earlier app data stays in place','Existing full-runtime setup is preserved; explicit controller migration is required');
  try { const name=failure?.name, code=failure?.code, message=failure?.message;
    const sshExit=failure?.sshExitCode, sshSignal=failure?.sshSignal, sshTermination=failure?.sshTermination, sshStderr=failure?.sshStderrCategory, sshNetwork=failure?.sshNetworkFailure;
    let sourceCommit: string | null = null;
    if (retry && isCustomerControllerPackage(process.resourcesPath)) {
      const entry = JSON.parse(fs.readFileSync(path.join(process.resourcesPath,'customer-host-entry.json'),'utf8'));
      if (typeof entry.sourceCommit === 'string' && /^[a-f0-9]{40}$/.test(entry.sourceCommit)) sourceCommit = entry.sourceCommit;
    }
    const record={kind:retry?'aglit-managed-viewer-retry-v1':'aglit-host-startup-failure-v1',phase:retry?'guest-connection':startupPhase,
      ...(retry?{sourceCommit,occurrence:retryOccurrence,sequence:++retrySequence,pid:process.pid,observedAt:new Date().toISOString()}:{}),
      errorClass:typeof name==='string'&&classes.includes(name)?name:'unknown',
      nativeCode:typeof code==='string'&&codes.includes(code)?code:null,
      category:typeof message==='string'&&messages.includes(message)?message:'unclassified',
      sshExitCode:typeof sshExit==='number'&&Number.isInteger(sshExit)&&sshExit>=0&&sshExit<=255?sshExit:null,
      sshSignal:typeof sshSignal==='string'&&['SIGTERM','SIGKILL','SIGABRT','SIGSEGV','SIGINT','SIGHUP'].includes(sshSignal)?sshSignal:null,
      sshTermination:typeof sshTermination==='string'&&['spawn-error','timeout','output-limit','signal','exit'].includes(sshTermination)?sshTermination:null,
      sshNetworkFailure:typeof sshNetwork==='string'&&['no-route','unreachable','refused','connect-timeout'].includes(sshNetwork)?sshNetwork:null,
      sshStderrCategory:typeof sshStderr==='string'&&['host-key','key-load','permission','network','connection-closed','unclassified'].includes(sshStderr)?sshStderr:null};
    try{console.error(JSON.stringify(record));}catch{/* Native private classification remains available if stderr is closed. */}
    // LaunchServices may discard stderr. Persist only this closed, bounded
    // classification after the exact native private profile is admitted.
    const profile=app.getPath('userData');
    if(process.platform==='win32'){await recordCustomerWindowsReconnectFailure(profile,'startup',error);return;}
    if(process.platform!=='darwin'||profile!==path.join(app.getPath('appData'),customerHostNamespace().profileName)||!isPrivateCustomerProfile(profile))return;
    const original=fs.lstatSync(profile,{bigint:true}),target=path.join(profile,retry?'customer-host-viewer-retries-v1.jsonl':'customer-host-startup-failures-v1.jsonl');
    const fd=fs.openSync(target,fs.constants.O_WRONLY|fs.constants.O_APPEND|fs.constants.O_CREAT|fs.constants.O_NOFOLLOW,0o600);
    try{
      const held=fs.fstatSync(fd,{bigint:true}),named=fs.lstatSync(target,{bigint:true}),current=fs.lstatSync(profile,{bigint:true});
      const bytes=Buffer.from(JSON.stringify(record)+'\n');
      if(!held.isFile()||held.uid!==BigInt(process.getuid!())||held.nlink!==1n||(held.mode&0o7777n)!==0o600n||
          held.size+BigInt(bytes.length)>65536n||held.dev!==named.dev||held.ino!==named.ino||
          current.dev!==original.dev||current.ino!==original.ino||current.mode!==original.mode||current.uid!==original.uid||!isPrivateCustomerProfile(profile))return;
      fs.writeSync(fd,bytes);fs.fsyncSync(fd);
    }finally{fs.closeSync(fd);}
  } catch { /* Diagnostics cannot replace cleanup or the original dialog. */ }
}

/** Fixed signed host controller. The guest supervisor owns application/provider code.
 * Static setup HTML is deliberately public and carries no identity or user metadata. */
async function startController() {
  const signedMacSource=getMacDevelopmentSourceCapability();
  // The source compiler runs in development; its admitted native Host keeps
  // the production controller's profile and lifecycle semantics.
  if(signedMacSource)process.env.NODE_ENV='production';
  const controllerPackage=isCustomerControllerPackage(process.resourcesPath);
  // Signed source acquisition is asynchronous and can finish after Electron is
  // ready. Only its sealed native capability admits that development timing.
  if (!app.isPackaged || app.isReady() && !signedMacSource || process.env.NODE_ENV && process.env.NODE_ENV !== 'production' || !controllerPackage){
    if(signedMacSource)console.error(JSON.stringify({kind:'aglit-source-host-package-admission-v1',packaged:app.isPackaged,ready:app.isReady(),controllerPackage}));
    throw new Error('Installed customer controller required');
  }
  process.env.NODE_ENV = 'production';
  const nativeWindowAction=customerHostWindowArguments(process.argv);
  const sourceSelector=customerWindowsOriginalSourceSelector(process.argv);
  if(sourceSelector&&(process.platform!=='win32'||customerWindowsStoreMode()!=='local-test'||nativeWindowAction.resources||nativeWindowAction.diagnostics||process.argv.some(value=>value.startsWith('--aglit-host-generation-standby')||value.startsWith('--aglit-public-release-check')||value.startsWith('--aglit-managed-windows-employee-'))||isManagedExistingVmPackage(process.resourcesPath)))throw Error('Exclusive original Store source request required');
  if((nativeWindowAction.resources||nativeWindowAction.diagnostics)&&process.platform!=='win32')throw Error('Windows Host window action required');
  const miniComputer = process.platform==='win32'?customerMiniComputerArgument(process.argv):undefined;
  const releaseSelector=customerPublicReleaseCheckArgument(process.argv);
  const restoreSelector=managedWindowsEmployeeRestoreArgument(process.argv);
  const prepareSelector=managedWindowsEmployeePrepareArgument(process.argv);
  if((nativeWindowAction.resources||nativeWindowAction.diagnostics)&&(releaseSelector||restoreSelector||prepareSelector||process.argv.some(value=>value.startsWith('--aglit-host-generation-standby'))||isManagedExistingVmPackage(process.resourcesPath)))throw Error('Exclusive ordinary Host window action required');
  if (miniComputer && (releaseSelector || restoreSelector || prepareSelector || isManagedExistingVmPackage(process.resourcesPath)))
    throw Error('Additional mini computers require the ordinary customer Host');
  if(process.argv.some(value=>value.startsWith('--aglit-host-generation-standby'))&&(prepareSelector||restoreSelector||releaseSelector))throw Error('Exclusive original Host generation required');
  if(prepareSelector&&(releaseSelector||restoreSelector||process.platform!=='win32'))throw Error('Exclusive original Windows preparation owner required');
  prepareWindowsCustomerProfileVerifier();
  if(restoreSelector&&(releaseSelector||process.platform!=='win32'||!isPrivateCustomerProfile(path.join(app.getPath('appData'),'Aglit Customer Host'))))throw Error('Exclusive original Windows restore owner required');
  if(releaseSelector&&(process.platform!=='win32'||!isPrivateCustomerProfile(path.join(app.getPath('appData'),'Aglit Customer Host'))))throw Error('Existing original Windows release owner required');
  startupPhase = 'private-profile';
  if (!configureCustomerHostProfile(app)) throw new Error('Original private controller profile required');
  if(sourceSelector){
    // A source request can reach only an existing original primary. Never
    // initialize a Host generation, setup owner or VM for this invocation.
    if(app.requestSingleInstanceLock()){app.releaseSingleInstanceLock();app.exit(1);return;}
    app.exit(0);return;
  }
  if(prepareSelector){
    // Only a new exclusive primary may run the reviewed headless factory.
    if(!app.requestSingleInstanceLock()){app.exit(1);return;}
    await app.whenReady();
    const proof=await prepareManagedWindowsEmployee(prepareSelector);
    assertCustomerManagedWindowsFactoryPlansClosed();
    process.stdout.write(JSON.stringify(proof)+'\n');app.releaseSingleInstanceLock();app.exit(0);return;
  }
  if(restoreSelector){
    // A running primary ignores this selector. Never terminate or focus it.
    if(!app.requestSingleInstanceLock()){app.exit(1);return;}
    await app.whenReady();
    const proof=await restoreManagedWindowsEmployee(restoreSelector);
    process.stdout.write(JSON.stringify(proof)+'\n');app.releaseSingleInstanceLock();app.exit(0);return;
  }
  const standby=isCustomerMacStoreRuntime()?undefined:await prepareHostGenerationStandby(app,app.getPath('userData'));
  if(!standby&&!isCustomerMacStoreRuntime()&&customerWindowsStoreMode()===undefined&&await launchCurrentHostGeneration(app,app.getPath('userData'),releaseSelector)){app.exit(0);return;}
  if(releaseSelector){
    if(process.platform!=='win32')throw Error('Supported Windows release owner required');
    const client=await prepareWindowsReleaseCheckClient(app.getPath('userData'),process.resourcesPath,releaseSelector);
    if(app.requestSingleInstanceLock(client.packet)){app.releaseSingleInstanceLock();app.exit(1);return;}
    // No setup, focus, SDK grant or new original is created by this invocation.
    try{const proof=await client.wait();process.stdout.write(JSON.stringify(proof)+'\n');app.exit(0);}catch{app.exit(1);}return;
  }
  if (!standby&&!app.requestSingleInstanceLock()) { app.exit(0); return; }
  if(nativeWindowAction.diagnostics){app.releaseSingleInstanceLock();app.exit(1);return;}
  if(nativeWindowAction.resources&&(standby||releaseSelector||restoreSelector||prepareSelector||isManagedExistingVmPackage(process.resourcesPath)))throw Error('Ordinary original Host resource controls required');
  let macStoreRuntime:Readonly<AdmittedMacStoreRuntime>|undefined;
  const assertRuntime = () => { if (!isCustomerHostRuntime()||(isCustomerMacStoreRuntime()&&!macStoreRuntime)) throw new Error('Native controller ownership changed'); };
  startupPhase = 'native-ready';
  await app.whenReady();
  if(isCustomerMacStoreRuntime()){const entry=JSON.parse(fs.readFileSync(path.join(process.resourcesPath,'customer-host-entry.json'),'utf8'));macStoreRuntime=await admitCustomerMacStoreRuntime(process.resourcesPath,entry.sourceCommit,app.getVersion());}
  assertRuntime();
  const assets = new Map<string, { path: string; type: string }>([
    ['/setup/local-employee', { path: 'index.html', type: 'text/html; charset=utf-8' }],
    ['/setup.js', { path: 'setup.js', type: 'application/javascript; charset=utf-8' }],
    ['/setup.css', { path: 'setup.css', type: 'text/css; charset=utf-8' }],
  ]);
  const server = http.createServer((request, response) => {
    const asset = request.method === 'GET' && assets.get(request.url ?? '');
    const resource=process.platform==='win32'&&request.method==='GET'?customerHostVmResourceAssets.get(request.url??''):undefined;
    if (!asset&&!resource) { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { 'content-type': (resource??asset!).type, 'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
    if(resource){response.end(resource.body);return;}
    fs.createReadStream(path.join(__dirname, '../renderer', asset!.path)).on('error', () => response.destroy()).pipe(response);
  });
  server.headersTimeout = 10000; server.requestTimeout = 15000;
  await new Promise<void>((resolve, reject) => { server.once('error', () => reject(new Error('Local setup unavailable'))); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Local setup unavailable');
  const origin = 'http://127.0.0.1:' + address.port, entry = origin + '/setup/local-employee';
  const resourceEntry=customerHostLocalVmSettingsEntry(entry);
  // Keep the active Host visible while reconnecting. Warm update candidates
  // stay private until the original generation hands over its window.
  const hostEnvironment=process.platform==='darwin'?customerHostNamespace().environment:
    createPublicReleaseSelection('host-app',process.env.AGLIT_PUBLIC_RELEASE_URL,()=>app.getPath('userData'))()==='https://github.com/Aglit-AI/host-app-release-canary'?'canary':'production';
  const customerMacApp=isCustomerMacStoreRuntime()||isCustomerVendorPackage(process.resourcesPath);
  const window = new BrowserWindow({ title: 'Aglit Mini Computer', ...customerHostWindowOptions(process.platform), show: !standby,
    webPreferences: { additionalArguments:['--aglit-host-environment='+hostEnvironment], contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
      preload: path.join(__dirname, 'setup-preload.cjs') } });
  window.on('page-title-updated', event => { event.preventDefault(); });
  await standby?.restoreSession(window.webContents.session);
  window.webContents.on('dom-ready', () => {
    void window.webContents.insertCSS(CUSTOMER_HOST_WINDOW_CSS).catch(() => {
      console.warn('Native window header unavailable');
    });
  });
  window.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
  let product: CustomerHostProductConnection | undefined;
  let computers: ReturnType<typeof createCustomerHostComputers<CustomerMacComputerContext | CustomerWindowsComputerContext>> | undefined;
  const selectedProduct = () => computers ? computers.current().connection() : product;
  let releaseCheck:Awaited<ReturnType<typeof mountWindowsReleaseCheck>>|undefined;
  const productOrigin=()=>selectedProduct()?new URL(selectedProduct()!.url).origin:undefined;
  window.webContents.on('will-navigate', (event, target) => { try { if (target !== entry && new URL(target).origin !== CUSTOMER_HOST_CONSOLE_ORIGIN && new URL(target).origin !== productOrigin() && !isCustomerConsoleSignInNavigation(window.webContents.getURL(), target)) event.preventDefault(); } catch { event.preventDefault(); } });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  let setup: ReturnType<typeof mountCustomerSetup> | ReturnType<typeof mountCustomerWindowsFirstPartySetup> | undefined;
  let macSourceReceiver:ReturnType<typeof startCustomerDesktopSourceReceiver>;
  const macSourceCancellation=new AbortController();
  const macSourceTransports=new Set<{close():Promise<void>;coldClose():Promise<void>}>();
  startupPhase = 'managed-enrollment';
  const managed = process.platform==='darwin'&&!isCustomerMacStoreRuntime()&&customerHostNamespace().managedAdoption ? ManagedMacGuestAuthority.open(assertRuntime) : undefined;
  if (process.platform === 'win32') startupPhase = 'windows-original-vm-inspection';
  const managedWindows = miniComputer ? null : await readCustomerManagedWindowsEnrollment();
  const managedVBox=managedWindows&&'binding' in managedWindows?managedWindows:null;
  const managedVBoxRuntime=managedVBox?new CustomerWindowsGuestRuntime({custody:customerManagedWindowsVBoxCustody(managedVBox.binding),storage:safeStorage,assertRuntime}):undefined;
  const adopted = Boolean(managed || managedWindows);
  if(standby&&(adopted?standby.ticket.mode!=='adopted':process.platform==='darwin'?standby.ticket.mode!==(isCustomerVendorPackage(process.resourcesPath)?'vendor-customer':'factory-customer'):process.platform!=='win32'||standby.ticket.mode!=='current-customer'))throw Error('Original enrolled guest warm handoff required');
  if(isManagedExistingVmPackage(process.resourcesPath)&&!adopted)throw new Error('This signed host artifact requires existing administrator-enrolled original VM');
  let authority: CustomerGuestAuthority | undefined = managed;
  let updating = false;
  let closing: Promise<void> | undefined, quitting = false;
  let managedRecovery:ReturnType<typeof createManagedViewerRecovery<Awaited<ReturnType<LocalMacGuestController['start']>>>>|undefined;
  let managedWindowsRecovery:ReturnType<typeof createManagedViewerRecovery<Awaited<ReturnType<CustomerWindowsGuestRuntime['openManagedProductUi']>>>>|undefined;
  let managedVBoxCandidate:Awaited<ReturnType<CustomerWindowsGuestRuntime['openManagedProductUi']>>|undefined;
  let managedVBoxAttempt:AbortController|undefined;
  let releaseUpdates:ReturnType<typeof startHostReleasePolling>|undefined;
  let updateCustody: Awaited<ReturnType<typeof mountCustomerHostUpdateCustody>> | undefined;
  const chatInvalidations=new Set<()=>void>();
  const invalidateChat=()=>{for(const listener of chatInvalidations){try{listener();}catch{/* Presentation cannot interrupt native lifecycle. */}}};
  const controller = new LocalMacGuestController(status=>{
    invalidateChat();
    if(managed&&(status.state==='recovering'||status.state==='error'))managedRecovery?.invalidate();
  }, { resolve: options => {
    if (!authority) throw new Error('Original native guest enrollment required'); return authority.resolve(options);
  } }, () => {
    if (!setup || !('custody' in setup) || !('tartExecutable' in setup.custody) ||
        typeof setup.custody.tartExecutable !== 'function') throw new Error('Native Tart enrollment required');
    return setup.custody.tartExecutable();
  });
  let accounts: ReturnType<typeof mountCustomerControllerAccounts> | undefined;
  const managedViewerCancelled = Symbol('managed-viewer-cancelled');
  let managedWindowsOpening: Promise<boolean> | undefined;
  const openManagedWindows = (): Promise<boolean> => {
    if (updating) return Promise.reject(new Error('Host update already preparing'));
    if (!managedWindows) return Promise.reject(new Error('Original managed Windows enrollment required'));
    if(product){window.show();window.focus();return Promise.resolve(true);}
    if (managedWindowsOpening) return managedWindowsOpening;
    managedWindowsOpening = (async () => {
      try {
        startupPhase = 'windows-guest-authorization';
        if(managedVBox){
          if(!managedWindowsRecovery)throw Error('Original managed VBox recovery required');
          await managedWindowsRecovery.connect();await showPrimary();return true;
        }
        product=await openCustomerManagedWindowsProductUi(async () => {
          assertRuntime();
          if(standby)return; // Private incumbent ticket transfers existing native viewer consent only.
          startupPhase = 'windows-existing-vm-consent';
          const result = await dialog.showMessageBox(window, { type: 'question', title: 'Open mini computer',
            message: 'Open your existing mini computer?', detail: 'Your apps and work will stay in place.',
            buttons: ['Open mini computer', 'Cancel'], defaultId: 0, cancelId: 1 });
          if (result.response !== 0) throw managedViewerCancelled;
          startupPhase = 'windows-guest-authorization';
        });
      } catch (error) { if (error === managedViewerCancelled) return false; throw error; }
      startupPhase = 'console-presentation';
      await showPrimary(); return true;
    })().finally(() => { managedWindowsOpening = undefined; });
    return managedWindowsOpening;
  };
  startupPhase = process.platform === 'win32' ? 'windows-native-host-identity' : 'local-os-owner';
  const localPrincipal=process.platform==='darwin'?createCustomerLocalOsOwner(app.getPath('userData'),assertRuntime):undefined;
  const originalPrincipal=localPrincipal?await localPrincipal():await readCustomerWindowsNativeFacts();
  let pendingWindowsHostOwner:Promise<void>|undefined;
  const assertHostOwner=async()=>{
    if(process.platform==='win32'){
      // Share only an in-flight live observation across concurrent IPC requests.
      // Every settled observation expires, and the private runtime is checked
      // again after the native read. VM effects retain full platform admission.
      return pendingWindowsHostOwner??=(async()=>{
        assertRuntime();
        const current=await readCustomerWindowsNativeOwner();
        assertRuntime();
        if(!('sid' in originalPrincipal)||current.sid!==originalPrincipal.sid||current.hostBinding!==originalPrincipal.hostBinding)
          throw new Error('Original host owner required');
      })().finally(()=>{pendingWindowsHostOwner=undefined;});
    }
    assertRuntime();if(!isPrivateCustomerProfile(app.getPath('userData')))throw new Error('Original private host profile required');
    const current=localPrincipal?await localPrincipal():await readCustomerWindowsNativeFacts();
    if('sid' in current&&'sid' in originalPrincipal?current.sid!==originalPrincipal.sid||current.hostBinding!==originalPrincipal.hostBinding:JSON.stringify(current)!==JSON.stringify(originalPrincipal))throw new Error('Original host owner required');
  };
  const chatIdentity=async(connection:object)=>{
      await assertHostOwner();
      if(!adopted&&process.platform==='win32'){
        const current=selectedProduct();
        if(connection!==current||current?.isLive?.()!==true||!current.nativeIdentity)throw Error('Original native customer chat identity required');
        return current.nativeIdentity;
      }
      if(connection!==product||!product)throw Error('Original authenticated host connection required');
      if(managed){if(controller.getStatus().state!=='ready')throw Error('Original managed viewer required');return managed.auditBinding();}
      if(managedVBox){
        await managedVBox.binding.assertLive();if(product.isLive?.()!==true)throw Error('Original authenticated managed VBox connection required');
        return{deviceId:managedVBox.enrollment.deviceId,deviceFingerprint:managedVBox.enrollment.publicKeyFingerprint,
          vmId:managedVBox.enrollment.vmId,hostBinding:managedVBox.enrollment.hostBinding,enrollmentSha256:managedVBox.enrollmentSha256};
      }
      const current=await readCustomerManagedWindowsHyperV();
      if(!managedWindows||!current?.enrollment.transport||current.power!=='running'||JSON.stringify(current.enrollment)!==JSON.stringify(managedWindows.enrollment))throw Error('Original managed Windows connection required');
      const file=path.win32.join(process.env.ProgramData!,'Aglit AI Host Controller','managed','host-vm-enrollment.json');
      const bytes=await fs.promises.readFile(file);
      try{return{deviceId:current.enrollment.deviceId,deviceFingerprint:current.enrollment.publicKeyFingerprint,
        vmId:current.enrollment.vmId,hostBinding:current.enrollment.hostBinding,enrollmentSha256:createHash('sha256').update(bytes).digest('hex')};}finally{bytes.fill(0);}
    };
  const physicalPipelines=process.platform==='win32'&&!managedVBox&&managedWindows?.enrollment.deviceId==='ecc0ab8810cb1ebf'
    ?mountCustomerHostPipelineLifecycle({profile:app.getPath('userData'),assertOwner:assertHostOwner,identity:chatIdentity,connection:()=>product??null,
      active:()=>!updating&&!closing&&!quitting&&!window.isDestroyed()&&(!standby||standby.active())}):undefined;
  const generationIdentity=async()=>{
    await assertHostOwner();if(!product?.isLive?.())throw Error('Original live guest connection required');
    if(!adopted&&process.platform==='darwin'&&setup&&'readWarmHostIdentity' in setup)return generationHash(isCustomerVendorPackage(process.resourcesPath)?vendorWarmCanonical(await setup.readWarmHostIdentity()):JSON.stringify(await setup.readWarmHostIdentity()));
    if(!adopted&&process.platform==='win32'&&setup&&'readHostUpdateIdentity' in setup)return generationHash(JSON.stringify(await setup.readHostUpdateIdentity()));
    const identity=await chatIdentity(product);
    return generationHash(JSON.stringify({...identity,principal:'sid' in originalPrincipal?{sid:originalPrincipal.sid,hostBinding:originalPrincipal.hostBinding}:{uid:originalPrincipal.uid,hostBinding:originalPrincipal.hostBinding,installationId:originalPrincipal.installationId}}));
  };
  startupPhase = 'native-sdk-mount';
  const bridgeAudit=adopted?createCustomerHostBridgeAudit({profile:app.getPath('userData'),resourcesPath:process.resourcesPath,assertOwner:assertHostOwner,identity:chatIdentity}):undefined;
  const downloadObserver=createCustomerDownloadObserver({resourcesPath:process.resourcesPath,adopted,window:()=>window,assertOwner:assertHostOwner,
    owner:'sid' in originalPrincipal?{sid:originalPrincipal.sid,hostBinding:originalPrincipal.hostBinding}:{uid:originalPrincipal.uid,hostBinding:originalPrincipal.hostBinding,installationId:originalPrincipal.installationId},
    assertCleanup:async()=>{const current=process.platform==='win32'&&computers?computers.current().setup:setup;if(current&&'assertDownloadCleanup' in current)await current.assertDownloadCleanup();},
    read:async(since,producerSourceCommit,viewer)=>{const current=process.platform==='win32'&&computers?computers.current().setup:setup;if(!current)throw Error('Actual fresh customer setup required');return current.readDownloadObservation(since,producerSourceCommit,viewer);}});
  const nativeSdk=mountCustomerHostSdk({profile:app.getPath('userData'),window:()=>window,assertOwner:assertHostOwner,audit:bridgeAudit,observeResponse:downloadObserver.response,identity:adopted||process.platform==='win32'?chatIdentity:undefined,active:()=>!standby||standby.active(),
    recover:async()=>{managedRecovery?.retry();managedWindowsRecovery?.retry();},
    connect:managed||managedVBox?async()=>{
      const recovery=managedWindowsRecovery??managedRecovery;
      if(!recovery||recovery.wanted()||updating||closing||quitting||window.isDestroyed())throw new Error('Original disconnected managed viewer required');
      startupPhase='guest-connection';await recovery.connect();
    }:undefined,
    currentConnection:()=>selectedProduct()??null,connection:async()=>{const selected=selectedProduct();return selected&&selected.isLive?.()!==false&&(computers||process.platform!=='darwin'||controller.getStatus().state==='ready')?selected:null;},
    state:()=>computers?(selectedProduct()?.isLive?.()?'ready':selectedProduct()?'unavailable':'setup'):managedRecovery&&!managedRecovery.wanted()||managedWindowsRecovery&&!managedWindowsRecovery.wanted()?'disconnected':product?(product.isLive?.()===false||process.platform==='darwin'&&controller.getStatus().state!=='ready'?'unavailable':'ready'):adopted?'unavailable':'setup'});
  window.webContents.session.setPermissionRequestHandler((contents,permission,callback,details)=>{
    // An explicit getUserMedia(audio-only) request in the original native SDK
    // document is the sole trigger. Camera, display capture and subframes retain
    // the default denial. The synchronous check stays denied so each actual
    // capture reaches this fresh owner/connection admission rather than a cache.
    if(permission!=='media'||!('mediaTypes' in details)||!Array.isArray(details.mediaTypes)||
        details.mediaTypes.length!==1||details.mediaTypes[0]!=='audio'||details.isMainFrame!==true){callback(false);return;}
    void (async()=>{
      let admission:Awaited<ReturnType<typeof nativeSdk.admitMicrophoneCapture>>|undefined;
      let granted=false;
      try{
        admission=await nativeSdk.admitMicrophoneCapture(contents,details);
        if(process.platform==='darwin'){
          const status=systemPreferences.getMediaAccessStatus('microphone');
          granted=status==='granted'||status==='not-determined'&&await systemPreferences.askForMediaAccess('microphone');
        }else granted=true;
        granted=granted&&admission.current()&&!window.isDestroyed()&&!closing&&!quitting&&!updating;
      }catch{granted=false;}
      finally{admission?.close();callback(granted);}
    })();
  });
  const storeBilling = mountCustomerWindowsStoreBilling({ window: () => window.isDestroyed() ? null : window, assertOwner: assertHostOwner });
  const macStoreBilling = isCustomerMacStoreRuntime() ? mountCustomerMacStoreBilling({window:()=>window.isDestroyed()?null:window,assertOwner:assertHostOwner}) : undefined;
  window.webContents.session.webRequest.onBeforeSendHeaders((details,callback)=>{
    let allowed=false;try{allowed=Boolean(selectedProduct()&&new URL(details.url).origin===productOrigin());}catch{}
    const headers={...details.requestHeaders};delete headers['x-aglit-local-guest-token'];
    callback({requestHeaders:allowed?{...headers,'x-aglit-local-guest-token':selectedProduct()!.token}:headers});
  });
  let sourceReceiver:ReturnType<typeof createCustomerWindowsOriginalSourceReceiver>|undefined;
  const ordinaryBeforeRequest=createCustomerHostBeforeRequest({
    macStore:isCustomerMacStoreRuntime(),consoleOrigin:CUSTOMER_HOST_CONSOLE_ORIGIN,
    currentUrl:()=>window.webContents.getURL(),selectedProduct,productOrigin,guestApiPort:managed?.options.guestApiPort,
  });
  const authorizeMacSourceHmr=async(target:URL):Promise<boolean>=>{
    if(!signedMacSource||getMacDevelopmentSourceCapability()!==signedMacSource||
      target.protocol!=='ws:'||target.hostname!=='127.0.0.1'||target.port!=='5174'||
      target.pathname!=='/__vite_hmr_desktop'||target.username||target.password||target.hash||
      !setup||!('originalDevelopmentGuest' in setup)||!macSourceReceiver)return false;
    const original=selectedProduct();
    const current=()=>!window.isDestroyed()&&!window.webContents.isDestroyed()&&!quitting&&!closing&&!updating&&
      getMacDevelopmentSourceCapability()===signedMacSource&&original!==undefined&&original===product&&selectedProduct()===original&&
      original.isLive?.()===true&&new URL(window.webContents.mainFrame.url).origin===new URL(original.url).origin;
    if(!current())return false;
    const guest=await setup.originalDevelopmentGuest();
    const state=controller.getStatus();
    if(!guest||state.state!=='ready'||state.vmId!==guest.enrollment.options.vmId)return false;
    await guest.assertLive();
    return current();
  };
  let sourceHmrObservation:string|undefined;
  const observeSourceHmr=(state:'admitted'|'frame-rejected'|'owner-rejected'|'verification-failed')=>{
    if(!signedMacSource||sourceHmrObservation===state)return;
    sourceHmrObservation=state;
    console.info(JSON.stringify({kind:'aglit-host-source-hmr-v1',state}));
  };
  window.webContents.session.webRequest.onBeforeRequest((details,callback)=>{
    let target:URL;try{target=new URL(details.url);}catch{ordinaryBeforeRequest(details,callback);return;}
    if(target.protocol==='ws:'&&target.pathname==='/__vite_hmr_desktop'){
      const originalFrame=()=>!window.isDestroyed()&&!window.webContents.isDestroyed()&&details.webContentsId===window.webContents.id&&details.frame===window.webContents.mainFrame;
      if(!originalFrame()){observeSourceHmr('frame-rejected');callback({cancel:true});return;}
      void (signedMacSource?authorizeMacSourceHmr(target):sourceReceiver?.authorizeHmrRequest(target)??Promise.resolve(false)).then(allowed=>{
        const frame=originalFrame();observeSourceHmr(!frame?'frame-rejected':allowed?'admitted':'owner-rejected');callback({cancel:!allowed||!frame});
      },()=>{observeSourceHmr('verification-failed');callback({cancel:true})});return;
    }
    ordinaryBeforeRequest(details,callback);
  });
  const directMedia=process.platform==='win32'&&!adopted?customerWindowsConsommeMedia({contents:window.webContents,setupOrigin:new URL(entry).origin,
    active:()=>!updating&&!closing&&!quitting&&!window.isDestroyed()&&(!standby||standby.active()),assertOwner:assertHostOwner,
    connection:()=>selectedProduct()??null,transport:async()=>{
      const current=computers?computers.current().setup:setup;
      return current&&'readDirectMediaTransport' in current?current.readDirectMediaTransport():null;
    }}):undefined;
  let presentationGeneration=0;
  const showPrimary=async(setupPage=false,releaseConsole=false)=>{
    const generation=++presentationGeneration;
    const currentProduct=selectedProduct();
    const developmentGuest=isCustomerMacStoreRuntime()&&Boolean(
      signedMacSource&&getMacDevelopmentSourceCapability()===signedMacSource||installedCustomerDevelopmentGuestBaseline()!==undefined);
    // The signed development guest owns the UI under test as well as its API.
    // Reuse the native-console SPA entry; public Console can serve older code.
    const fallback=developmentGuest&&currentProduct?new URL('/setup/local-employee',currentProduct.url).href:currentProduct?.url??entry;
    const target=releaseConsole?CUSTOMER_HOST_CONSOLE_ORIGIN+'/pipeline#host-app':setupPage?entry:developmentGuest?fallback:adopted?CUSTOMER_HOST_CONSOLE_ORIGIN+'/':CUSTOMER_HOST_CONSOLE_SETUP;
    let deadline:ReturnType<typeof setTimeout>|undefined;
    try{await directMedia?.prepare(target);if(generation!==presentationGeneration||window.isDestroyed())return;await Promise.race([window.loadURL(target),new Promise<never>((_resolve,reject)=>{deadline=setTimeout(()=>reject(new Error('Console unavailable')),15000);})]);}
    catch{if(generation===presentationGeneration&&!window.isDestroyed()){await directMedia?.prepare(fallback);if(generation===presentationGeneration&&!window.isDestroyed())await window.loadURL(fallback);}}
    finally{if(deadline)clearTimeout(deadline);}
    if(!window.isDestroyed()&&(!standby||standby.active()))window.show();
  };
  window.webContents.on('did-navigate',(_event,target,status)=>{if(status>=400&&new URL(target).origin===CUSTOMER_HOST_CONSOLE_ORIGIN)void window.loadURL(selectedProduct()?.url??entry).catch(()=>undefined);});
  window.webContents.on('did-fail-load',(_event,code,_description,target,mainFrame)=>{if(mainFrame&&code!==-3&&target!==entry&&target!==selectedProduct()?.url)void window.loadURL(selectedProduct()?.url??entry).catch(()=>undefined);});
  const detachManagedViewer=async()=>{invalidateChat();nativeSdk.revoke();const old=product;product=undefined;await old?.detach?.();await controller.detachManagedForUpdate();};
  if(managedVBox&&managedVBoxRuntime)managedWindowsRecovery=createManagedViewerRecovery({
    blocked:()=>updating||Boolean(closing)||quitting||window.isDestroyed(),assertOwner:assertHostOwner,
    detach:async()=>{
      managedVBoxAttempt?.abort();invalidateChat();nativeSdk.revoke();
      const old=new Set([product,managedVBoxCandidate]);product=undefined;managedVBoxCandidate=undefined;
      const results=await Promise.allSettled([...old].map(value=>value?.detach?.()));
      const failed=results.filter((value):value is PromiseRejectedResult=>value.status==='rejected');
      if(failed.length)throw new AggregateError(failed.map(value=>value.reason),'Owned managed viewer closure unconfirmed');
    },
    connect:async()=>{
      const attempt=new AbortController();managedVBoxAttempt=attempt;
      try{const connection=await managedVBoxRuntime.openManagedProductUi(managedVBox.binding,attempt.signal);managedVBoxCandidate=connection;return connection;}
      finally{if(managedVBoxAttempt===attempt)managedVBoxAttempt=undefined;}
    },
    publish:connection=>{product=connection;managedVBoxCandidate=undefined;connection.onInvalidated?.(()=>{invalidateChat();nativeSdk.invalidateChat();managedWindowsRecovery?.invalidate();});},
    failed:error=>{recordStartupFailure(error,true);console.warn(JSON.stringify({kind:'aglit-managed-viewer-retry-v1',reason:'connection-unavailable'}));},
  });
  if(managed)managedRecovery=createManagedViewerRecovery({
    blocked:()=>updating||Boolean(closing)||quitting||window.isDestroyed(),assertOwner:assertHostOwner,
    detach:detachManagedViewer,connect:()=>controller.start(managed.options),
    publish:active=>{product={url:active.url,token:active.token,isLive:()=>controller.getStatus().state==='ready',onInvalidated:listener=>{chatInvalidations.add(listener);return()=>{chatInvalidations.delete(listener);};}};},
    failed:error=>{
      recordStartupFailure(error,true);
      const value=error as {message?:unknown;code?:unknown;sshStderrCategory?:unknown;sshNetworkFailure?:unknown};
      const reasons=['Original host owner required','Native controller ownership changed','Managed host enrollment revoked','Original managed VM configuration changed','Original managed VM directory alias changed','Original canonical managed VM directory required','Original managed enrollment custody required','Original managed VM directory custody changed','Original managed host native verification failed','Start the original managed VM before opening its desktop','Original managed VM private address unavailable','Original managed guest network connection unavailable','Managed device identity verification failed','Guest does not possess the registered managed device identity','Guest local viewer credential unavailable','Authenticated guest SSH connection failed','Guest API did not become healthy'];
      console.warn(JSON.stringify({kind:'aglit-managed-viewer-retry-v1',reason:typeof value?.message==='string'&&reasons.includes(value.message)?value.message:'connection-unavailable',
        code:typeof value?.code==='string'&&['ETIMEDOUT','ECONNREFUSED','EPIPE','ECONNRESET','ABORT_ERR','EHOSTUNREACH','ENETUNREACH','EHOSTDOWN','ENETDOWN','EACCES','EPERM'].includes(value.code)?value.code:null,
        sshNetworkFailure:typeof value?.sshNetworkFailure==='string'&&['no-route','unreachable','refused','connect-timeout'].includes(value.sshNetworkFailure)?value.sshNetworkFailure:null,
        sshCategory:typeof value?.sshStderrCategory==='string'&&['host-key','key-load','permission','network','connection-closed','unclassified'].includes(value.sshStderrCategory)?value.sshStderrCategory:null}));
    },
  });
  const stopGuest=async(intent?:CustomerHostVmCloseIntent)=>{const originalSetup=setup;if(managedWindowsRecovery){await managedWindowsRecovery.stop();return controller.getStatus();}if(managedRecovery){await managedRecovery.stop();return controller.getStatus();}if(intent==='host-close'&&originalSetup&&'custody'in originalSetup)await closeCustomerHostVm(intent,{save:()=>originalSetup.custody.suspendVendorGuestExplicitly(),stop:()=>originalSetup.custody.stopVendorGuestExplicitly()});if(originalSetup&&'closeOriginalVm'in originalSetup)await originalSetup.closeOriginalVm(intent??'user-stop');nativeSdk.revoke();const old=product;product=undefined;await old?.detach?.();if(managedWindows)return controller.getStatus();const status=await controller.stop(undefined,intent);if(intent==='user-stop'&&originalSetup&&'custody'in originalSetup)await closeCustomerHostVm(intent,{save:()=>originalSetup.custody.suspendVendorGuestExplicitly(),stop:()=>originalSetup.custody.stopVendorGuestExplicitly()});return status;};
  const openGuest=async(options:Parameters<LocalMacGuestController['start']>[0])=>{
    if(updating||closing||quitting||window.isDestroyed())throw new Error('Host connection is closing or updating');
    if(managedRecovery){
      if(!managed||JSON.stringify(options)!==JSON.stringify(managed.options))throw new Error('Original enrolled managed VM required');
      startupPhase='guest-connection';await managedRecovery.connect();
      if(!managedRecovery.wanted()||updating||closing||quitting||window.isDestroyed())return{success:false,...controller.getStatus()};
      startupPhase='console-presentation';await showPrimary();return{success:controller.getStatus().state==='ready',...controller.getStatus()};
    }
    invalidateChat();nativeSdk.invalidateChat();
    startupPhase = 'guest-connection';
    const active=await controller.start(options);product={url:active.url,token:active.token,isLive:()=>controller.getStatus().state==='ready',onInvalidated:listener=>{chatInvalidations.add(listener);return()=>{chatInvalidations.delete(listener);};}};
    startupPhase = 'console-presentation';
    await showPrimary();return{success:true,...active.status};
  };
  if (process.platform === 'darwin' && !managed) {
    startupPhase='customer-storage-preparation';
    await prepareCustomerControllerStorage(app.getPath('userData'), assertRuntime, window);
    startupPhase='customer-storage-admission';
    const storage = createCustomerControllerStorage(app.getPath('userData'), assertRuntime);
    accounts = mountCustomerControllerAccounts(assertRuntime);
    setup = mountCustomerSetup({ storage, accounts,...(macStoreRuntime?{macStoreRuntime}:{}),
      ...(getMacDevelopmentSourceCapability()?{sourceDevelopment:{start:async(enrollment,_ssh,_destination,signal)=>{
        if(!macSourceReceiver)throw Error('The original Desktop source receiver is unavailable');
        await macSourceReceiver.waitForReady(enrollment,signal);
      }}}:{}),
      isOriginalGuestVmSettingsEntry:(value,action)=>{const connection=selectedProduct();return Boolean(isCustomerMacStoreRuntime()&&signedMacSource&&getMacDevelopmentSourceCapability()===signedMacSource&&(!computers||computers.current().setup===setup)&&connection?.isLive?.()===true&&controller.getStatus().state==='ready'&&isCustomerHostDevelopmentVmSettingsEntry(value,connection.url,action));},
      qualification:downloadObserver.qualification,registerIpc: false,active:()=>!updating&&!closing&&!quitting&&(!standby||standby.active()), window: () => window.isDestroyed() ? null : window, origin,
      guestModels: startCustomerGuestModelSelection, status: () => controller.getStatus(), startGuest: openGuest, stopGuest:()=>stopGuest('user-stop'), openProduct:async()=>{if(signedMacSource&&(updating||closing||quitting))throw Error('Original Host is closing');await showPrimary();},
      focusGuestWindow: async () => { if (!setup || !('custody' in setup) || !product || window.isDestroyed()) return false;
        const current = await setup.custody.current(), active = controller.getStatus();
        if (current.state !== 'enrolled' || current.vmId !== active.vmId || active.state === 'stopped') return false;
        window.show(); window.focus(); return true; } });
    if (!('authority' in setup)) throw new Error('Native Mac customer authority unavailable'); authority = setup.authority;
    const originalSetup = setup;
    macSourceReceiver=startCustomerDesktopSourceReceiver({signal:macSourceCancellation.signal,
      resolveOriginalGuest:()=>originalSetup.originalDevelopmentGuest(),
      startOriginalDevelopmentRuntime:async(staged,guest,signal)=>{
        const transport=await ensureCustomerDesktopDevelopmentRuntime(staged,guest,signal);macSourceTransports.add(transport);
      },
    });
    if (isCustomerVendorPackage(process.resourcesPath)) {
      const original: CustomerMacComputerContext = { setup: originalSetup, connection: () => product,
        assertSelectionIdle: () => originalSetup.assertSelectionIdle(),
        describe: () => originalSetup.describeComputer(), show: () => showPrimary(!product?.isLive?.()),
        shutdown: () => stopGuest('user-stop').then(() => undefined), dispose: async () => {} };
      computers = createCustomerHostComputers({ profile: app.getPath('userData'), storage, original, assertOwner: assertHostOwner,
        selected: () => { invalidateChat(); nativeSdk.revoke(); },
        open: async profile => { let context: CustomerMacComputerContext; context = openCustomerMacComputerContext({ profile, origin, accounts: accounts!, window: () => window,
          assertRuntime, active: () => !updating&&!closing&&!quitting&&(!standby||standby.active()),
          show: async setupPage => { if (computers?.current() === context) await showPrimary(setupPage); }, changed: () => { invalidateChat(); nativeSdk.invalidateChat(); } }); return context; },
      });
    }

  } else if (adopted) { /* Native administrative adoption never mounts fresh setup. */
  } else if (process.platform === 'win32') {
    setup = mountCustomerWindowsFirstPartySetup({ registerIpc:false,qualification:downloadObserver.qualification,
      window:()=>window.isDestroyed()?null:window,origin,
      active:()=>!updating&&!closing&&!quitting&&(!standby||standby.active()),
      onGuestReady:async(connection,reconnecting)=>{nativeSdk.revoke();const old=product;product=connection;await old?.detach?.();if(!isCustomerHostLocalVmSettingsEntry(window.webContents.getURL(),entry)&&(!reconnecting||new URL(window.webContents.getURL()).origin!==CUSTOMER_HOST_CONSOLE_ORIGIN))await showPrimary();},
      onGuestDisconnected:async()=>{nativeSdk.revoke();const old=product;product=undefined;await old?.detach?.();}
    });
  } else throw new Error('Supported native host required');
  await computers?.restore();
  if (setup) ipcMain.handle('customer-first-party-setup', (event, request) => (computers?.current().setup ?? setup!).handleRequest(event, request));
    if (computers) ipcMain.handle('customer-host-computers-v1', async (event, input) => {
      const allowed = () => event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame &&
        [entry, CUSTOMER_HOST_CONSOLE_ORIGIN].some(value => value === event.senderFrame?.url || value === new URL(event.senderFrame!.url).origin);
      if (!allowed() || updating || closing || quitting || standby&&!standby.active()) throw Error('Original Host window required');
      await assertHostOwner(); if (!allowed()) throw Error('Original Host window changed');
      const request = parseCustomerHostComputersRequest(input);
      if(request.action!=='list'&&await downloadObserver.qualification())throw Error('Original public qualification owns the selected computer');
      if (request.action === 'list') return computers!.list();
      if (request.action === 'create') return computers!.create();
      if (request.action === 'select') return computers!.select(request.computerId);
      if (request.action === 'shutdown') return computers!.shutdown(request.computerId);
      throw Error('Unknown mini computer action');
    });
  const vmControlJournal = createCustomerHostVmControlJournal({ profile: app.getPath('userData'), storage: safeStorage,
    assertOwner: assertHostOwner, prepareWindowsDirectory: ensureCustomerWindowsPrivateDirectory });
  const vmControl = startCustomerHostVmControl({
    connection: () => (process.platform === 'win32' ? selectedProduct() : product) ?? null,
    controls: () => process.platform === 'win32' && computers ? computers.current().setup.vmControls : setup?.vmControls,
    active: () => !adopted && !updating && !closing && !quitting && (!standby || standby.active()),
    claim: receipt => vmControlJournal.claim(receipt),
    observe: value => console.info(JSON.stringify({ kind: 'aglit-native-host-vm-control-v1', ...value })),
  });
  const stopOriginal = async (intent?:CustomerHostVmCloseIntent,closedSourceSetup?:NonNullable<typeof setup>) => {
    let failure: unknown;
    try { if (setup && 'custody' in setup) {
      if(intent==='host-close'){
        if(closedSourceSetup){
          if(!signedMacSource||closedSourceSetup!==setup||!('assertCleanupOperationsIdle' in setup)||typeof setup.assertCleanupOperationsIdle!=='function')throw Error('Original source cleanup ownership changed');
          setup.assertCleanupOperationsIdle();
        }else setup.assertSelectionIdle();
        const current=await setup.custody.current();if(current.vmId&&current.state!=='enrolled'){
        if(!('closeOriginalSetup' in setup.custody))throw new Error('Finish the original mini computer setup before closing');}}
      else await setup.custody.cancelFactorySetup();
    } } catch (error) { failure = error; }
    if(failure&&intent==='host-close')throw failure;
    try { await stopGuest(intent); } catch (error) { failure = failure ? new AggregateError([failure, error], 'Original VM cleanup did not settle') : error; }
    if (failure) throw failure;
  };
  let cleanupStage='cleanup-producers';
  const cleanupPhase=(phase:string)=>{cleanupStage=phase;if(signedMacSource)console.info(JSON.stringify({kind:'aglit-host-source-cleanup-phase-v1',phase}));};
  const cleanup = () => closing ??= (async () => {
    cleanupPhase('cleanup-preflight');await downloadObserver.preflightCleanup();
    cleanupPhase('cleanup-producers');
    if(macSourceTransports.size){
      cleanupPhase('source-selection');
      if(!setup||!('custody' in setup))throw Error('Original source mini computer setup is unavailable');
      // An already-running setup operation can still present its product after
      // new IPC is blocked. Join/veto it before releasing this owning viewer.
      setup.assertSelectionIdle();
    }
    cleanupPhase('source-quiesce');const resumeSource=await macSourceReceiver?.quiesce();
    let closedSourceSetup:NonNullable<typeof setup>|undefined;
    // Source VM RAM restores can retain stale VirtIOFS handles. Close only the
    // idle original development runtime and observe a real guest OS shutdown.
    const releaseSourceViewer=macSourceTransports.size>0&&!window.isDestroyed()&&window.webContents.getURL()!==entry;
    try{
      if(releaseSourceViewer){
        cleanupPhase('source-viewer');
        // Normal document navigation releases only this Host's viewer. Foreign
        // WebRTC viewers and provider/session ownership still veto cold-close.
        nativeSdk.revoke();await showPrimary(true);
        if(window.isDestroyed()||window.webContents.getURL()!==entry)throw Error('The original Host viewer could not close');
      }
      const sourceTransport=[...macSourceTransports].at(-1);
      if(sourceTransport){
        cleanupPhase('source-guest');
        console.info(JSON.stringify({kind:'aglit-host-source-cold-close-v1',phase:'closing-guest'}));
        const originalSetup=setup;
        await sourceTransport.coldClose();
        if(!originalSetup||setup!==originalSetup)throw Error('Original source cleanup ownership changed');
        // This exact native guest has positively stopped. Its normal SSH loss
        // may report recovering; setup operations must still remain idle.
        closedSourceSetup=originalSetup;
        console.info(JSON.stringify({kind:'aglit-host-source-cold-close-v1',phase:'guest-stopped'}));
      }
    }catch(error){
      resumeSource?.();
      if(releaseSourceViewer&&!window.isDestroyed())try{await showPrimary()}catch{console.error('The original development viewer could not reopen')}
      throw error;
    }
    cleanupPhase('source-transports');await macSourceReceiver?.close();macSourceCancellation.abort();
    await Promise.all([...macSourceTransports].map(transport=>transport.close()));macSourceTransports.clear();
    await sourceReceiver?.dispose();
    cleanupPhase('cleanup-billing');storeBilling.dispose();
    macStoreBilling?.dispose();
    cleanupPhase('cleanup-pipelines');await physicalPipelines?.dispose();
    cleanupPhase('cleanup-vm-control');await vmControl.dispose();
    cleanupPhase('cleanup-release');releaseUpdates?.dispose();
    await releaseCheck?.dispose();
    managedRecovery?.cancel();
    managedWindowsRecovery?.cancel();
    cleanupPhase('cleanup-vm');await stopOriginal('host-close',closedSourceSetup);
    cleanupPhase('cleanup-computers');await computers?.dispose();
    ipcMain.removeHandler('customer-first-party-setup');
    ipcMain.removeHandler('customer-host-window-v1');
    ipcMain.removeHandler('customer-host-computers-v1');
    // detach() joins the actual owned guestcontrol process. Failed opens also
    // remain tracked until close; neither a stopped VM nor revoked UI proves it.
    cleanupPhase('cleanup-relays');
    if(process.platform==='win32')assertCustomerWindowsGuestUiRelaysClosed();
    if(process.platform==='win32'){assertManagedWindowsVBoxRelaysClosed();assertManagedWindowsVBoxPinsClosed();assertCustomerManagedWindowsVBoxBindingsClosed();}
    cleanupPhase('cleanup-server');nativeSdk.dispose(); server.closeAllConnections();
    await new Promise<void>(resolve => { if (!server.listening) resolve(); else server.close(() => resolve()); });
    // Freeze cleanup only after the original guest and local transport joined.
    cleanupPhase('cleanup-custody');await downloadObserver.cleanup();
    cleanupPhase('cleanup-setup');await setup?.dispose();cleanupPhase('cleanup-accounts');await accounts?.dispose();
    cleanupPhase('cleanup-verifier');await closeCustomerWindowsNativeOwnerVerifier();cleanupPhase('cleanup-complete');
  })().catch(async error => {
    if(process.platform==='win32')await recordCustomerWindowsReconnectFailure(app.getPath('userData'),cleanupStage,error);
    if(signedMacSource){
      const code=typeof error==='object'&&error!==null&&'code' in error?error.code:undefined;
      const reason=new Map<unknown,string>([
        ['AGLIT_GUEST_VIEWERS_ACTIVE','viewers-active'],
        ['AGLIT_GUEST_SESSIONS_ACTIVE','sessions-active'],
        ['AGLIT_GUEST_PROVIDER_WORK_ACTIVE','provider-work'],
        ['AGLIT_GUEST_IDLE_UNAVAILABLE','idle-unavailable'],
      ]).get(code)??(error instanceof Error?new Map([
        ['Original source mini computer setup is unavailable','setup-unavailable'],
        ['The original Host viewer could not close','viewer-open'],
        ['Guest viewers must drain before changing development source','viewers-active'],
        ['Guest provider work must finish before changing development source','provider-work'],
        ['Mini computer must shut down before reopening development source','shutdown-unconfirmed'],
      ]).get(error.message)??'cleanup-failed':'cleanup-failed');
      console.error(JSON.stringify({kind:'aglit-host-source-cleanup-veto-v1',phase:cleanupStage,reason}));
    }
    closing = undefined; throw error;
  });
  app.on('before-quit', event => { if (quitting) return; event.preventDefault(); void cleanup().then(async () => { cleanupPhase('cleanup-update-custody');await updateCustody?.dispose(); quitting = true; cleanupPhase('cleanup-quit');app.quit(); })
    .catch(async(error) => { if(signedMacSource)try{await resumeMacDevelopmentSourceAfterQuitVeto(signedMacSource)}catch{console.error(JSON.stringify({kind:'aglit-host-source-cleanup-veto-v1',phase:'source-resume',reason:'observer-resume-failed'}))}
      const code=typeof error==='object'&&error!==null&&'code' in error?error.code:undefined;
      const detail=new Map<unknown,string>([
        ['AGLIT_GUEST_VIEWERS_ACTIVE','Your mini computer still has a connected viewer. Close its viewers, then try quitting again.'],
        ['AGLIT_GUEST_SESSIONS_ACTIVE','Finish active mini computer sessions, then try quitting again.'],
        ['AGLIT_GUEST_PROVIDER_WORK_ACTIVE','Wait for mini computer tasks to finish, then try quitting again.'],
        ['AGLIT_GUEST_IDLE_UNAVAILABLE','Mini computer idle state could not be verified. Your work was preserved. Keep Aglit open and retry.'],
      ]).get(code)??'Keep Aglit open and stop your mini computer before quitting.';
      void dialog.showErrorBox('Mini computer cleanup could not finish',detail); }); });
  // This controller starts after app.whenReady(). Keep repeat POSIX shutdown
  // requests on the same guarded cleanup path: Electron's native handler
  // restores SIG_DFL after its first signal, which would bypass a prior veto.
  if(process.platform!=='win32'){
    const requestQuit=()=>app.quit();
    process.on('SIGTERM',requestQuit);process.on('SIGINT',requestQuit);
    app.once('quit',()=>{process.removeListener('SIGTERM',requestQuit);process.removeListener('SIGINT',requestQuit);});
  }
  window.on('close', event => {
    if (quitting) return;
    event.preventDefault();
    app.quit();
  });
  const showVmResources=async()=>{
    if(process.platform!=='win32'||adopted||!setup||updating||closing||quitting||window.isDestroyed()||standby&&!standby.active())throw Error('Original Host resource controls unavailable');
    await assertHostOwner();
    await setup.vmControls.owner();
    await assertHostOwner();
    if(updating||closing||quitting||window.isDestroyed()||standby&&!standby.active())throw Error('Original Host window changed');
    await window.loadURL(resourceEntry);window.show();window.focus();
  };
  let diagnosticPending:Promise<unknown>|undefined;
  if(process.platform==='win32'&&!adopted&&customerWindowsStoreMode()==='local-test')sourceReceiver=createCustomerWindowsOriginalSourceReceiver({
    window,profile:app.getPath('userData'),assertOwner:assertHostOwner,
    active:()=>!updating&&!closing&&!quitting&&!window.isDestroyed()&&!computers?.hasAdditionalComputers()&&(!standby||standby.active()),
    currentConnection:()=>selectedProduct()??null,
    owner:async()=>{const current=computers?computers.current().setup:setup;if(!current)throw Error('Original source setup required');return current.vmControls.owner();},
    reloadRuntime:async input=>{
      const current=computers?computers.current().setup:setup;
      if(!current||!('reloadDevelopmentRuntime' in current))throw Error('The selected mini computer cannot reload development code');
      return current.reloadDevelopmentRuntime(input);
    },
    restore:async()=>{if(!updating&&!closing&&!quitting&&!window.isDestroyed())await showPrimary();},
  });
  const captureStreamDiagnostics=()=>{
    if(!['win32','darwin'].includes(process.platform)||updating||closing||quitting||window.isDestroyed()||standby&&!standby.active())return Promise.reject(Error('Original active Host required'));
    return diagnosticPending??=captureCustomerHostStreamDiagnostics({window,assertOwner:assertHostOwner,profile:app.getPath('userData')}).finally(()=>{diagnosticPending=undefined;});
  };
  if(process.platform==='win32'&&!adopted)ipcMain.handle('customer-host-window-v1',async(event,input)=>{
    const allowed=()=>!window.isDestroyed()&&!window.webContents.isDestroyed()&&event.sender===window.webContents&&event.senderFrame===window.webContents.mainFrame&&isCustomerHostLocalVmSettingsEntry(event.senderFrame.url,entry)&&!updating&&!closing&&!quitting&&(!standby||standby.active());
    if(!allowed()||!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).join(',')!=='action'||input.action!=='show-product')throw Error('Original local resource window required');
    await assertHostOwner();if(!allowed())throw Error('Original Host window changed');
    // Navigation does not own or cancel the native start. Before its product
    // lease is ready, show the existing local setup/progress view.
    await showPrimary(selectedProduct()?.isLive?.()!==true);return {shown:true};
  });
  const applicationMenu=Menu.buildFromTemplate([
    { label: 'Aglit Mini Computer', submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'quit' }] },
    { label: customerMacApp?'Settings':'Mini computer', submenu: [
      { id:'host-public-update-status',label:isCustomerMacStoreRuntime()?'Updates: Managed by App Store':customerWindowsStoreMode()!==undefined?'Updates: Managed by Microsoft Store':'Updates: Not checked',enabled:false },
      { label: 'Show mini computer', visible: !isCustomerMacStoreRuntime()&&!isCustomerVendorPackage(process.resourcesPath), click: () => { if (managedWindows) { void openManagedWindows().catch(() => dialog.showErrorBox('Managed desktop unavailable', 'The original mini computer could not be opened.')); return; } if (!window.isDestroyed()) { window.show(); window.focus(); } } },
      { label: 'Open Console', visible: adopted, click: () => { if (!window.isDestroyed()) void showPrimary(false,true); } },
      { label: 'Reconnect mini computer', visible: Boolean(managed||managedVBox), click: () => { if(managedVBox){void stopGuest().then(()=>openManagedWindows()).catch(()=>dialog.showErrorBox('Managed desktop unavailable','The original managed mini computer could not be verified.'));return;}if (managed) void stopGuest().then(() => openGuest(managed.options)).catch(() => dialog.showErrorBox('Managed desktop unavailable', 'The original managed mini computer could not be verified.')); } },
      { label: 'Setup and settings', visible: !adopted, click: () => { if (!window.isDestroyed()) { void showPrimary(true); window.focus(); } } },
      {label:'Virtual machine resources',visible:process.platform==='win32'&&!adopted,accelerator:'CmdOrCtrl+,',click:()=>{void showVmResources().catch(()=>dialog.showErrorBox('Resources unavailable','The original mini computer is preserved. Finish its current action and try again.'));}},
      {label:'Capture stream diagnostics',visible:['win32','darwin'].includes(process.platform),accelerator:'CmdOrCtrl+Shift+D',click:()=>{void captureStreamDiagnostics().catch(()=>dialog.showErrorBox('Diagnostics unavailable','Keep the original stream open and try again.'));}},
      { label: adopted ? 'Disconnect mini computer' : 'Stop mini computer', click: () => { if (managedWindows) { app.quit(); return; } void stopOriginal('user-stop').catch(() => dialog.showErrorBox('Mini computer could not stop', 'Open setup and retry Stop. The original mini computer has been preserved.')); } },
    ] }, { role: 'editMenu' }, { role: 'windowMenu' },
    ...(process.platform==='win32'&&!isManagedExistingVmPackage(process.resourcesPath) ? [{ label: 'Mini computers', submenu: customerMiniComputerMenu({
      root: customerMiniComputerRoot(app.getPath('userData')), current: miniComputer, assertOwner: assertRuntime,
    }) }] : []),
  ]);
  if(!standby)Menu.setApplicationMenu(applicationMenu);
  app.on('activate', () => { if(standby&&!standby.active())return;if (managedWindows) { void openManagedWindows().catch(() => dialog.showErrorBox('Managed desktop unavailable', 'The original mini computer could not be opened.')); return; } if (managed) { if (!window.isDestroyed()) { window.show(); window.focus(); } else void openGuest(managed.options).catch(() => dialog.showErrorBox('Managed desktop unavailable', 'The original managed mini computer could not be verified.')); return; } if (!window.isDestroyed()) { window.show(); window.focus(); } });
  app.on('window-all-closed', () => app.quit());
  app.on('second-instance', (_event,argv,_directory,data) => {
    if(argv.some(value=>value.startsWith('--aglit-original-source-request'))){
      try{const request=customerWindowsOriginalSourceSelector(argv);if(request)void sourceReceiver?.handleRequest(request).catch(()=>undefined);}catch{/* Malformed source selectors never change native intent. */}return;
    }
    let requested:ReturnType<typeof customerHostWindowArguments>;try{requested=customerHostWindowArguments(argv);}catch{return;}
    if(requested.resources){void showVmResources().catch(()=>undefined);return;}
    if(requested.diagnostics){void captureStreamDiagnostics().catch(()=>undefined);return;}
    if(argv.some(x=>x.startsWith('--aglit-managed-windows-employee-restore')||x.startsWith('--aglit-managed-windows-employee-prepare')))return;
    if(argv.some(x=>x.startsWith('--aglit-public-release-check'))){try{releaseCheck?.accept(data);}catch{/* Malformed selectors never focus or change native intent. */}return;}
 if (managedWindows) { void openManagedWindows().catch(() => dialog.showErrorBox('Managed desktop unavailable', 'The original mini computer could not be opened.')); return; } if (managed) { if (!window.isDestroyed()) { window.show(); window.focus(); } return; } if (!window.isDestroyed()) { window.show(); window.focus(); } });
  try {
    if(nativeWindowAction.resources)await showVmResources();
    else if (managed) await openGuest(managed.options);
    else if (managedWindows) { if (!await openManagedWindows()) { await cleanup(); quitting = true; app.quit(); return; } }
    else if(standby&&process.platform==='darwin'&&setup&&'standbyHostUpdate' in setup){await setup.standbyHostUpdate(standby.ticket.requestId);}
    else if(process.platform==='darwin'&&!isCustomerMacStoreRuntime()&&setup&&'continueHostUpdate' in setup&&await setup.continueHostUpdate()){/* Same running factory VM, genuine native owner rebind. */}
    else { await showPrimary(true); if(setup&&'openReadyProductUi' in setup){const resumed=await setup.openReadyProductUi();if(resumed){product=resumed;await showPrimary();}} }
    const qualification=await downloadObserver.qualification();
    if(qualification){
      if(adopted||standby||!setup)throw Error('Fresh original customer qualification required');
      const qualifiedSetup=setup;
      const qualificationWindow=()=>{
        if(updating||closing||quitting||computers&&computers.current().setup!==qualifiedSetup)throw Error('Original public qualification setup changed');
        return window;
      };
      await runCustomerPublicQualification({qualification,window:qualificationWindow,invoke:async(request:unknown)=>{
        await qualification.assert();qualificationWindow();
        const result=await qualifiedSetup.invokeQualification(request);
        await qualification.assert();qualificationWindow();return result;
      }});
    }
    if(process.platform==='win32'&&managedVBox&&managedVBoxRuntime){
      try{releaseCheck=await mountWindowsReleaseCheck({profile:app.getPath('userData'),resources:process.resourcesPath,version:app.getVersion(),assertOwner:assertHostOwner,
        available:()=>Boolean(product&&!updating&&!closing&&!quitting&&!window.isDestroyed()),verifyManaged:input=>verifyManagedWindowsPublicRelease(managedVBoxRuntime,managedVBox.binding,input)});}catch{console.warn('Native managed release verification unavailable');}
    }else if(process.platform==='win32'&&setup&&'verifyPublicRelease' in setup){
      const originalSetup=setup;
      try{releaseCheck=await mountWindowsReleaseCheck({profile:app.getPath('userData'),resources:process.resourcesPath,version:app.getVersion(),assertOwner:assertHostOwner,
        available:()=>Boolean(product&&!computers?.hasAdditionalComputers()&&!updating&&!closing&&!quitting&&!window.isDestroyed()),verify:input=>originalSetup.verifyPublicRelease(input)});}catch{console.warn('Native public release verification unavailable');}
    }
    if(standby){
      await standby.activate({identity:generationIdentity,...(['factory-customer','vendor-customer'].includes(standby.ticket.mode)?{commitNative:()=>controller.completeWarmHostUpdate()}:{}),ready:async()=>{
        await nativeSdk.inspectReady(generationIdentity);
        if(JSON.stringify(await hostConsoleAccount(window))!==JSON.stringify({accountState:standby.ticket.accountState,accountSha256:standby.ticket.accountSha256}))throw Error('Original authenticated Console account required');
        if(window.isDestroyed()||new URL(window.webContents.getURL()).origin!==CUSTOMER_HOST_CONSOLE_ORIGIN)throw Error('Actual candidate Console UI required');
        const proof=await window.webContents.executeJavaScript("(async()=>{if(document.readyState!=='complete'||typeof window.electronAPI?.customerHost?.getConnectionState!=='function')return false;const state=await window.electronAPI.customerHost.getConnectionState();return state?.version===1&&state.state==='ready';})()",false);
        if(proof!==true)throw Error('Actual candidate native SDK UI readiness required');
      }});Menu.setApplicationMenu(applicationMenu);window.show();
    }
    startupPhase = 'native-update-owner';
    // Adopted hosts use the warm generation protocol exclusively; never publish
    // the legacy stop-first prepare-update capability as a fallback.
    if(!isCustomerMacStoreRuntime()&&!adopted&&!isCustomerVendorPackage(process.resourcesPath)&&process.platform==='darwin'&&setup&&'prepareFactoryHostUpdate' in setup){
      const currentSetup=setup;
      updateCustody=await mountCustomerHostUpdateCustody({profile:app.getPath('userData'),appData:app.getPath('appData'),resourcesPath:process.resourcesPath,adopted:false,
        factoryCustomer:{inspect:()=>currentSetup.inspectFactoryHostUpdate()},assertRuntime,
        prepare:async target=>{
          if(!target||updating||closing||quitting||controller.getStatus().state!=='ready')throw Error('Original factory viewer remains busy');
          const releaseIdle=nativeSdk.reserveUpdate();updating=true;let armed=false;
          try{
            const preservation=await currentSetup.prepareFactoryHostUpdate(target,async()=>{await assertHostOwner();if(closing||quitting)throw Error('Original native user remains active');armed=true;});
            invalidateChat();nativeSdk.invalidateChat();const previous=product;product=undefined;await previous?.detach?.();
            await controller.detachFactoryForUpdate();await downloadObserver.preflightCleanup();
            nativeSdk.dispose();server.closeAllConnections();
            await new Promise<void>(resolve=>{if(!server.listening)resolve();else server.close(()=>resolve());});
            await downloadObserver.cleanup();await currentSetup.dispose();await accounts?.dispose();return preservation;
          }catch(error){if(!armed){updating=false;releaseIdle();}throw error;}
        },exitAfterAcknowledgement:async()=>{await closeCustomerWindowsNativeOwnerVerifier();quitting=true;app.quit();}});
    }
    else if (process.platform === 'win32' && customerWindowsStoreMode()===undefined && setup && 'prepareCurrentCustomerUpdate' in setup) {
      const currentSetup = setup;
      // Publish private native ownership now; strict settled-custody admission runs on each authenticated request.
      try {
        updateCustody = await mountCustomerHostUpdateCustody({
          profile:app.getPath('userData'),appData:app.getPath('appData'),resourcesPath:process.resourcesPath,
          adopted:false,currentCustomer:{inspect:() => currentSetup.inspectCurrentCustomerUpdate()},assertRuntime,
          prepare:async () => {
            if (updating || closing || quitting) throw new Error('Original native customer operation remains busy');
            const releaseIdle=nativeSdk.reserveUpdate();
            updating = true;
            try {
              const source = JSON.parse(await fs.promises.readFile(path.join(process.resourcesPath,'customer-host-entry.json'),'utf8')).sourceCommit;
              const preservation = await currentSetup.prepareCurrentCustomerUpdate(source,async () => {
                invalidateChat();nativeSdk.invalidateChat();const previous=product;product=undefined;
                await previous?.detach?.();assertCustomerWindowsGuestUiRelaysClosed();
              });
              nativeSdk.dispose();server.closeAllConnections();
              await new Promise<void>(resolve => { if (!server.listening) resolve(); else server.close(() => resolve()); });
              await currentSetup.dispose();await accounts?.dispose();return preservation;
            } catch (error) { updating = false;releaseIdle();throw error; }
          },
          exitAfterAcknowledgement:async () => { await closeCustomerWindowsNativeOwnerVerifier();quitting=true;app.quit(); },
        });
      } catch { /* Optional update transport must not block fresh customer setup. */ }
    }
    const releaseSource = JSON.parse(fs.readFileSync(path.join(process.resourcesPath, 'customer-host-entry.json'), 'utf8')).sourceCommit;
    if (typeof releaseSource !== 'string' || !/^[a-f0-9]{40}$/.test(releaseSource)) throw Error('Installed customer controller required');
    if(!isCustomerMacStoreRuntime()&&(process.platform==='darwin'||process.platform==='win32')&&customerWindowsStoreMode()===undefined)releaseUpdates=startHostReleasePolling({
      profile:app.getPath('userData'),version:app.getVersion(),sourceCommit:releaseSource,platform:process.platform==='darwin'?'mac':'win',assertOwner:assertHostOwner,
      apply:async update=>{
        if(!adopted&&(!setup||(process.platform==='darwin'?!('inspectFactoryHostUpdate' in setup):process.platform==='win32'?!('inspectCurrentCustomerUpdate' in setup):true)))return 'unsupported';
        await assertHostOwner();
        if(computers?.hasAdditionalComputers()||updating||closing||quitting||managedWindowsOpening||controller.getStatus().state==='starting'||nativeSdk.updateBusy()||powerMonitor.getSystemIdleTime()<60)return 'busy';
        if(!adopted){
          if(process.platform==='darwin'&&setup&&'inspectFactoryHostUpdate' in setup){try{await setup.inspectFactoryHostUpdate();await setup.assertWarmHostUpdateSupported();}catch{return 'busy';}}
          else if(process.platform==='win32'&&setup&&'inspectCurrentCustomerUpdate' in setup){try{await setup.inspectCurrentCustomerUpdate();}catch{return 'busy';}}
          else return 'unsupported';
        }
        const factorySetup=!adopted&&process.platform==='darwin'&&setup&&'prepareWarmHostUpdate' in setup?setup:undefined;
        let transferredRequest:string|undefined,transferredPid:number|undefined;
        try{return await applyPublicHostRelease({app,profile:app.getPath('userData'),resourcesPath:process.resourcesPath,installedVersion:app.getVersion(),mode:adopted?'adopted':process.platform==='darwin'?(isCustomerVendorPackage(process.resourcesPath)?'vendor-customer':'factory-customer'):'current-customer',identity:generationIdentity,...(factorySetup?{
          prepareNative:async(ticket:import('./customer-host-generation-contract').HostGenerationTicket)=>{await factorySetup.prepareWarmHostUpdate({sourceCommit:ticket.sourceCommit,version:ticket.version,requestId:ticket.requestId,receiptSha256:ticket.receiptSha256},assertHostOwner);},
          commitNative:async(ticket:import('./customer-host-generation-contract').HostGenerationTicket,ready:import('./customer-host-generation-contract').HostGenerationReady)=>{transferredRequest=ticket.requestId;transferredPid=ready.pid;await factorySetup.commitWarmHostUpdate(ready.pid,generationHash(ticket.mode==='vendor-customer'?vendorWarmCanonical(ready):JSON.stringify(ready)));},
          assertTransferred:async()=>{if(!transferredRequest||!transferredPid)throw Error('Original native transfer required');await factorySetup.assertWarmTransferred(transferredRequest,transferredPid);},
        }:{}),account:()=>hostConsoleAccount(window),session:(requestId,capability,account)=>hostConsoleSession(window,requestId,capability,account),beforeCommit:()=>downloadObserver.preflightCleanup(),
          reserve:()=>{if(updating||closing||quitting||managedWindowsOpening||powerMonitor.getSystemIdleTime()<60)throw Error('Original native user remains active');const release=nativeSdk.reserveUpdate();updating=true;return()=>{updating=false;release();};},
          retire:async()=>{await cleanup();await updateCustody?.dispose();quitting=true;app.quit();},
          assertOwner:assertHostOwner},update);
        }catch(error){throw error;}
      },
      status:value=>{const item=Menu.getApplicationMenu()?.getMenuItemById('host-public-update-status');if(item)item.label=value.phase==='applying'?'Updates: Installing '+value.version:value.phase==='pending'?'Update pending: '+value.version+' (waiting until idle)':value.phase==='unsupported'||value.phase==='ready'?'Update downloaded: '+value.version+' (native apply unavailable)':value.phase==='current'?'Updates: Up to date':value.phase==='downloading'?'Updates: Downloading '+value.version:value.phase==='checking'?'Updates: Checking':'Updates: Unavailable';},
    });
  }
  catch (error) { await recordStartupFailure(error); await cleanup(); throw new Error('Local setup could not open'); }
}
void startController().catch(async error => { await recordStartupFailure(error); if(!process.argv.some(x=>x.startsWith('--aglit-public-release-check')||x.startsWith('--aglit-managed-windows-employee-restore')||x.startsWith('--aglit-managed-windows-employee-prepare')))dialog.showErrorBox('Aglit setup unavailable',startupFailureMessages[publicStartupFailureCode()]); app.exit(1); });
