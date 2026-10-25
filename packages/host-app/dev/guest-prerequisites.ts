import { customerGuestBrowserPhases, customerGuestBrowserPolicyPhases, customerGuestBrowserPolicyReasons } from '../electron/customer-guest-browser-bootstrap';
import { customerNativeBootstrapPhaseLabel } from '../../host-setup-shared/src/contracts/customer-native-bootstrap-progress';
import { customerMacGuestAwakeCommand } from '../electron/customer-mac-guest-awake';
// Development-only composition. Production bootstrap still uses its signed
// installed runtime; development provisions an official standalone Node first.
import { app } from 'electron';
import { randomUUID, createHash } from 'node:crypto';
import { captureDevelopmentSource } from './source-packet.cjs';
import { probeDevelopmentSourceRuntime } from './source-resume';
import { spawn } from 'node:child_process';
import type { CustomerMacVendorConsumer } from '../electron/customer-mac-vendor-consumer';
import { customerGuestSshOptions, shellQuote } from '../electron/customer-mac-guest-provisioning';
import { customerGuestLocalOwnerProgram } from '../electron/customer-guest-local-owner';
import { customerGuestDevelopmentNativeBootstrapLaunchProgram as customerGuestNativeBootstrapLaunchProgram, parseCustomerGuestNativeInstalledReceipt } from '../electron/customer-guest-native-bootstrap';
import { customerGuestAccountCopyProgram } from '../electron/customer-guest-account-copy';
import type { CustomerLocalOsPrincipal } from '../electron/customer-local-os-owner';
import type { CustomerControllerStorage } from '../electron/customer-controller-storage';
import type { CustomerLocalDraft } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import type { mountCustomerControllerAccounts } from '../electron/customer-controller-accounts';

const node = '"$HOME/Library/Application Support/Aglit Host Development/runtime/node-v25.6.0-darwin-arm64/bin/node"';
export const customerDevelopmentNodePreparation = customerMacGuestAwakeCommand + String.raw`set -eu
umask 077
test "$(/usr/bin/uname -m)" = arm64
/usr/sbin/sysctl -n hw.model | /usr/bin/grep -Eq '^VirtualMac[0-9,]+$'
root="$HOME/Library/Application Support/Aglit Host Development"
runtime="$root/runtime"
/bin/mkdir -p "$runtime"
for directory in "$root" "$runtime"; do
 test ! -L "$directory"
 test "$(/usr/bin/stat -f %u "$directory")" = "$(/usr/bin/id -u)"
 test "$(/usr/bin/stat -f %Lp "$directory")" = 700
done
target="$runtime/node-v25.6.0-darwin-arm64"
if test ! -e "$target"; then
 stage=$(/usr/bin/mktemp -d "$runtime/install.XXXXXX")
 trap '/bin/rm -rf "$stage"' EXIT
 /usr/bin/curl --disable --fail --silent --show-error --proto '=https' --max-redirs 0 --max-filesize 80000000 --output "$stage/node.tar.gz" https://nodejs.org/dist/v25.6.0/node-v25.6.0-darwin-arm64.tar.gz
 test "$(/usr/bin/shasum -a 256 "$stage/node.tar.gz" | /usr/bin/cut -d ' ' -f 1)" = 5bfb537a913368152c5eba6aafe43ec834b23ee0ca4b96e5e18253937fe4103e
 /usr/bin/tar -xzf "$stage/node.tar.gz" -C "$stage"
 /bin/mv "$stage/node-v25.6.0-darwin-arm64" "$target"
fi
test ! -L "$target"
test "$(/usr/bin/shasum -a 256 "$target/bin/node" | /usr/bin/cut -d ' ' -f 1)" = b7512d27cbbe6127b514d9993280a628bf7c56f963fd1cf3be8020b888e0dfba
test "$("$target/bin/node" --version)" = v25.6.0
/bin/mkdir -p "$HOME/Library/Application Support/Aglit Customer Guest/profile"
printf ready`;

export async function prepareDevelopmentGuestPrerequisites(deps: {
  consumer: CustomerMacVendorConsumer; storage: CustomerControllerStorage;
  owner(): Promise<Readonly<CustomerLocalOsPrincipal>>;
  accounts: ReturnType<typeof mountCustomerControllerAccounts>; selection: CustomerLocalDraft;
  signal: AbortSignal; assertDevelopment(): void; progress(phase: string): void;
}) {
  deps.assertDevelopment();
  if (app.isPackaged || process.env.NODE_ENV !== 'development') throw Error('Unpackaged development guest required');
  const owner = await deps.owner(), record = await deps.consumer.activate(owner), options = deps.consumer.options(record);
  const live = async () => { deps.assertDevelopment(); deps.signal.throwIfAborted(); await deps.consumer.assertLive(record, owner); };
  const destination = options.sshUser + '@' + await deps.consumer.privateAddress(record, deps.signal);
  const ssh = customerGuestSshOptions(options, 'bootstrap');
  let prerequisiteStep = 'node';
  async function rpc(command: string, input?: Buffer, requestSignal: AbortSignal = deps.signal): Promise<string> {
    await live();
    try { return await new Promise<string>((resolve, reject) => {
      const child = spawn('/usr/bin/ssh', [...ssh, destination, command], { stdio: ['pipe', 'pipe', 'pipe'], signal: AbortSignal.any([deps.signal,requestSignal]) });
      let output = '', diagnostics = '', progressBuffer = '', exceeded = false;
      child.stdout.on('data', bytes => { output += bytes; if (output.length > 16384) { exceeded = true; child.kill('SIGKILL'); } });
      child.stderr.on('data', bytes => {
        if (diagnostics.length + bytes.length <= 16384) diagnostics += bytes;
        progressBuffer += bytes;
        if (progressBuffer.length > 4096) { progressBuffer = ''; return; }
        let end: number;
        while ((end = progressBuffer.indexOf('\n')) >= 0) {
          const line = progressBuffer.slice(0,end); progressBuffer = progressBuffer.slice(end+1);
          try { const value = JSON.parse(line);
            if(Object.keys(value).sort().join(',')==='kind,phase'&&value.kind==='aglit-development-source-progress-v1'&&['dependencies','build','start','first-login-assistant','browser-first-launch'].includes(value.phase))
              deps.progress(value.phase==='dependencies'?'Preparing local development…':value.phase==='build'?'Building local development…':value.phase==='first-login-assistant'?'Finishing macOS setup…':value.phase==='browser-first-launch'?'Starting your browser…':'Connecting your AI…');
            if (Object.keys(value).sort().join(',') === 'kind,phase' && value.kind === 'aglit-guest-prerequisite-progress-v1' &&
                ['vendor-policy','chrome','codex','computer-tools','microphone'].includes(value.phase))
              deps.progress(customerNativeBootstrapPhaseLabel(value.phase));
          } catch { /* Never expose vendor output. */ }
        }
      }); child.stdin.on('error', () => child.kill());
      child.once('error', () => { reject(Error('Development guest transport unavailable')); });
      child.once('close', status => {
        let phase: string | undefined, nativeFailure: object | undefined;
        for (const line of diagnostics.split('\n')) try { const value = JSON.parse(line);
          if (Object.keys(value).sort().join(',') === 'kind,phase' && value.kind === 'aglit-development-source-failed-v1' &&
              ['resume-owner','resume-plist','resume-manifest','resume-files','resume-selection','resume-account','resume-credential','resume-vendor','resume-capture','resume-container','resume-listener','resume-image','resume-ancestry','resume-health','resume-continuity','source', 'dependencies', 'build', 'start', 'prepare-electron', 'first-login-assistant', 'browser-first-launch', 'stage-electron-signature', 'stage-input', 'stage-owner', 'stage-manifest', 'stage-directory', 'stage-archive', 'stage-list', 'stage-unpack', 'stage-payload', 'stage-worker', 'stage-workspace', 'stage-fleet', 'stage-native', 'stage-signature', 'stage-permissions'].includes(value.phase)) phase = value.phase;
          if(Object.keys(value).sort().join(',')==='kind,phase,policyPhase,reason,status'&&value.kind==='aglit-development-browser-failed-v1'&&
             customerGuestBrowserPhases.includes(value.phase)&&(value.policyPhase===null||customerGuestBrowserPolicyPhases.includes(value.policyPhase))&&
             (value.reason===null||customerGuestBrowserPolicyReasons.includes(value.reason))&&(value.status===null||Number.isSafeInteger(value.status)))nativeFailure=value;
          if (Object.keys(value).sort().join(',') === 'browserPhase,browserPolicyPhase,browserPolicyReason,command,kind,nativeCode,phase,reason,status,timedOut,vendorPolicyControls,vendorPolicyErrorCode,vendorPolicyPhase' && value.kind === 'aglit-guest-prerequisite-failed-v1' &&
              ['admission','vendor-policy','chrome','codex','computer-tools','microphone'].includes(value.phase) &&
              [null,'curl','hdiutil','codesign','spctl','ditto','xattr','PlistBuddy','sysctl','uname','sh','bash','open','python3'].includes(value.command) &&
              (value.status === null || Number.isSafeInteger(value.status)) && typeof value.timedOut === 'boolean' &&
              [null,'Vendor download changed','Invalid vendor version','Vendor destination appeared during installation','Reviewed official vendor installer required'].includes(value.reason) &&
              [null,'ENOENT','EEXIST','EACCES','ENOSPC'].includes(value.nativeCode) &&
              (value.browserPhase === null || customerGuestBrowserPhases.includes(value.browserPhase)) &&
              (value.browserPolicyPhase === null || customerGuestBrowserPolicyPhases.includes(value.browserPolicyPhase)) &&
              (value.browserPolicyReason === null || customerGuestBrowserPolicyReasons.includes(value.browserPolicyReason)) &&
              [null,'preflight','enrollment','sudo','native-read','native-authorize','native-set','readback','ax-permission','ax-layout','ax-needs-auth','ax-restore','ax-context','ax-runtime','ax-image','ax-signature','ax-responsibility','ax-db-read','ax-db-write','ax-grant-check','ax-trust','ax-open','ax-pane-pending','ax-scroll','ax-select','ax-action-uncertain','ax-selection-pending','ax-auth-observe','ax-auth-credential','ax-auth-submit','ax-auth-account-mismatch','ax-auth-preferences','ax-auth-format','ax-auth-directory','ax-auth-keychain-metadata','ax-auth-keychain','ax-auth-enrollment'].includes(value.vendorPolicyPhase) &&
              (value.vendorPolicyErrorCode === null || Number.isSafeInteger(value.vendorPolicyErrorCode)) &&
              Array.isArray(value.vendorPolicyControls) && value.vendorPolicyControls.length <= 8 && value.vendorPolicyControls.every((row: Record<string, unknown>) =>
                row && Object.keys(row).sort().join(',') === 'label,role,value' && Object.values(row).every(v => typeof v === 'string' && v.length <= 120 && !/[\x00-\x1f]/.test(v)))) {
            phase = value.phase; nativeFailure = value;
          }
        } catch { /* Only a closed public phase can leave the guest. */ }
        diagnostics = '';
        if (nativeFailure) console.warn(JSON.stringify({ development: true, nativeFailure }));
        status === 0 && !exceeded ? resolve(output) : reject(Error('Development guest prerequisite failed', { cause: { status, phase, step: prerequisiteStep } }));
      });
      child.stdin.end(input);
    }); } finally { input?.fill(0); await live(); }
  }
  const saved = await deps.storage.get<{ installationId: string; vmId: string; revision: string }>('customer-development-runtime-v1', record.vmId);
  if (saved && (Object.keys(saved).sort().join(',') !== 'installationId,revision,vmId' || saved.installationId !== owner.installationId ||
      saved.vmId !== record.vmId || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(saved.revision)))
    throw Error('Original development guest bootstrap required');
  const revision = saved?.revision ?? randomUUID();
  if (!saved) await deps.storage.put('customer-development-runtime-v1', record.vmId, { installationId: owner.installationId, vmId: record.vmId, revision });
  const identity = { kind: 'customer-local-guest-owner-v1', installationId: owner.installationId, hostBinding: owner.hostBinding, vmId: record.vmId, enrollmentRevision: revision };
  deps.progress('Preparing local development…');
  const packet = await captureDevelopmentSource(deps.signal);
  const sourceSha256 = createHash('sha256').update(JSON.stringify(packet.sourceManifest)).digest('hex');
  const selectionSha256 = createHash('sha256').update(JSON.stringify(deps.selection)).digest('hex');
  type Resume = {kind:'aglit-development-prerequisites-v1';identity:typeof identity;sourceSha256:string;selectionSha256:string;compiledRuntime:string;provider:'codex';accountId:string;browserAccountId:string;native:object};
  const previous = await deps.storage.get<Resume>('customer-development-runtime-v1', record.vmId+':prerequisites');
  if(previous && (Object.keys(previous).sort().join(',')!=='accountId,browserAccountId,compiledRuntime,identity,kind,native,provider,selectionSha256,sourceSha256' ||
      previous.kind!=='aglit-development-prerequisites-v1'||JSON.stringify(previous.identity)!==JSON.stringify(identity)||previous.provider!=='codex'||
      !/^[a-f0-9-]{36}$/.test(previous.accountId)||previous.browserAccountId!==previous.accountId||
      !/^[a-f0-9]{64}$/.test(previous.sourceSha256)||!/^[a-f0-9]{64}$/.test(previous.selectionSha256)))throw Error('Original development prerequisite receipt required');
  const resume = previous && previous.sourceSha256===sourceSha256 && previous.selectionSha256===selectionSha256 && previous.compiledRuntime===packet.compiledRuntime ? previous : undefined;
  const resumeNative=resume?parseCustomerGuestNativeInstalledReceipt(JSON.stringify(resume.native)):undefined;
  prerequisiteStep='resume';
  const resumed = await probeDevelopmentSourceRuntime({rpc,node,owner:identity,packet,
    ...(resume?{account:{accountId:resume.accountId,browserAccountId:resume.browserAccountId,model:deps.selection.model!,native:{chrome:resumeNative!.chrome.version,codex:resumeNative!.codex.version}}}:{})});
  if(resumed.state==='ready' && resume){
    const native=parseCustomerGuestNativeInstalledReceipt(JSON.stringify(resume.native));
    deps.progress('Reconnecting your AI…');
    return {packet,revision,native,provider:resume.provider,accountId:resume.accountId,browserAccountId:resume.browserAccountId,record,destination,ssh,node,rpc};
  }
  if(resumed.state==='loaded')throw Error('Stop the original development runtime before changing its bootstrap or source');
  deps.progress('Preparing the development runtime…');
  if (await rpc('/bin/sh -c ' + shellQuote(customerDevelopmentNodePreparation), undefined) !== 'ready') throw Error('Official development Node unavailable');
  prerequisiteStep = 'native-owner';
  if (await rpc(node + ' -e ' + shellQuote(customerGuestLocalOwnerProgram), Buffer.from(JSON.stringify(identity))) !== 'installed')
    throw Error('Development guest owner unavailable');
  // Account import uses the existing protected vault and the same guest-side
  // custody/first-copy program. No credential is printed or persisted in logs.
  const assertAccountOwner = async (current: CustomerLocalOsPrincipal) => {
    await live(); if (current.installationId !== owner.installationId || current.nativeSessionId !== owner.nativeSessionId) throw Error('Original development owner required');
  };
  const primaryProvider = deps.selection.primaryProvider;
  if (!primaryProvider || !deps.selection.providers.includes(primaryProvider) || !deps.selection.model)
    throw Error('Select a connected development model first');
  const copied: { provider: typeof primaryProvider; accountId: string; credential: string }[] = [];
  const credentials: Buffer[] = [];
  try {
    for (const provider of deps.selection.providers) {
      const account = await deps.accounts.enrollLocalProvider(owner, provider, deps.signal, assertAccountOwner).catch(async error => {
        if (provider !== 'codex' || !(error instanceof Error) || error.message !== 'Existing Codex login unavailable') throw error;
        await assertAccountOwner(owner);
        const existing = deps.accounts.listExisting(owner.installationId).find(account => account.provider === 'codex');
        return existing ?? deps.accounts.signInCodex(owner, deps.signal, assertAccountOwner);
      });
      const credential = deps.accounts.credential(owner.installationId, account.id, provider); credentials.push(credential);
      copied.push({ provider, accountId: account.id, credential: credential.toString('base64') });
    }
    prerequisiteStep = 'account';
    const result = JSON.parse(await rpc(node + ' -e ' + shellQuote(customerGuestAccountCopyProgram), Buffer.from(JSON.stringify({ version: 1,
      installationId: owner.installationId, hostBinding: owner.hostBinding, vmId: record.vmId, accounts: copied }))));
    if (!Array.isArray(result.receipts) || result.receipts.length !== copied.length || copied.some(account =>
      result.receipts.filter((receipt: { provider?: string; accountId?: string; state?: string }) =>
        receipt.provider === account.provider && receipt.accountId === account.accountId && receipt.state === 'ready').length !== 1))
      throw Error('Development guest account import unavailable');
  } finally { for (const credential of credentials) credential.fill(0); }
  const accountId = copied.find(account => account.provider === primaryProvider)!.accountId;
  const browserAccountId = copied.find(account => account.provider === 'codex')?.accountId;
  copied.length = 0;
  prerequisiteStep = 'native-apps';
  deps.progress('Preparing your mini computer…');
  const native = parseCustomerGuestNativeInstalledReceipt(await rpc(node + ' -e ' + shellQuote(customerGuestNativeBootstrapLaunchProgram), Buffer.from(JSON.stringify(identity))));
  deps.progress('Preparing your mini computer…');
  if(primaryProvider==='codex'&&deps.selection.providers.length===1&&browserAccountId===accountId){
    const {state,chrome,codex,microphoneCable}=native;
    await live();
    await deps.storage.put('customer-development-runtime-v1',record.vmId+':prerequisites',{kind:'aglit-development-prerequisites-v1',identity,sourceSha256,selectionSha256,compiledRuntime:packet.compiledRuntime,
      provider:primaryProvider,accountId,browserAccountId,native:{state,chrome,codex,microphoneCable}});
  }
  return { packet, revision, native, provider: primaryProvider, accountId, browserAccountId, record, destination, ssh, node, rpc };
}
