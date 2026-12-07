import {customerGuestSshOptions,shellQuote} from './customer-guest-ssh-options';
export {customerGuestSshOptions,shellQuote} from './customer-guest-ssh-options';
import type { NativeCustomerGuestEnrollment } from '../electron/customer-mac-guest-authority';
import type { CustomerHostVmCloseIntent } from '../../host-setup-shared/src/contracts/customer-host-vm-lifecycle';
import { customerMacGuestAwakeCommand } from './customer-mac-guest-awake';
import { spawn } from 'node:child_process';
import { redactCustomerGuestInstallError } from './customer-guest-install-error';
import { createHash,randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import type { LocalMacGuestOptions } from '../electron/local-mac-guest';
import type { CustomerGuestRestoreJournal } from './customer-guest-restore-journal';
import type { NativeCustomerGuestBaseline as CustomerGuestBaseline } from '../../host-setup-shared/src/contracts/customer-guest-baseline-contract';
import {admittedCustomerGuestBaseline} from '../electron/customer-development-guest-baseline';
import {customerGuestArchiveIdentity,type CustomerGuestArchiveIdentity} from './customer-guest-archive-identity';
import {stageStreamedCustomerGuestRepair} from './customer-guest-streamed-repair';
import {customerMacCliBootstrapCommand,customerMacCliStopCommand} from './customer-mac-cli-bootstrap';
import {parseCustomerGuestAppInstallStep,type CustomerGuestAppInstallStep} from '../../host-setup-shared/src/contracts/customer-guest-app-install-failure';

/** Resolved by authenticated native custody, never from renderer settings or setup leases. */
export interface CustomerGuestActivation {
  /** Unpackaged source development only; issued by its original native VM owner. */
  readonly sourceDevelopment?: { assertOriginal(): Promise<void> };
  readonly options: Readonly<LocalMacGuestOptions>;
  /** Checks owner/OAuth, host enrollment, explicit activation, VM provenance and live publisher. */
  assertLive(): Promise<void>;
  /** Installs the attested guest app over the already enrolled SSH transport. */
  install(sshArgs: readonly string[], destination: string, signal: AbortSignal): Promise<void>;
  /** Disconnects owned transports. A source-owned explicit Stop may also stop
   * the original guest; failed vendor reconnects preserve its running work. */
  close(intent?:CustomerHostVmCloseIntent): Promise<void>;
  /** Requires the actual already-armed native factory lifetime. */
  detachForHostUpdate?():Promise<void>;
  completeHostUpdate?():Promise<void>;
  readonly warmForHostUpdate?:true;
  /** Synchronous cancellation notification; returns an owned unsubscribe callback. */
  onRevoked(revoke: () => void): () => void;
  /** Main-only original factory lifecycle; never caller VM home/process input. */
  readonly ownedVm?: CustomerGuestOwnedVm;
}
export interface CustomerGuestOwnedVm {
  privateAddress(signal: AbortSignal): Promise<string>;
  stopOriginal(): Promise<void>;
  /** Authenticated OS shutdown; failure must preserve the running VM. */
  shutdownOriginal?(): Promise<void>;
  /** Native state save; unsupported/error must never fall back to shutdown. */
  suspendOriginal?(): Promise<void>;
}
export interface CustomerGuestAuthority {
  resolve(options: Readonly<LocalMacGuestOptions>): Promise<CustomerGuestActivation>;
}

/** Local artifacts must be returned by a pinned publisher verifier, not by request payloads. */
export interface CustomerGuestArtifact {
  file: string;
  sha256: string;
  nativeBaseline?: CustomerGuestBaseline;
  cliBootstrap?: import('../../host-setup-shared/src/contracts/customer-cli-bootstrap.cjs').CustomerCliBootstrap;
}

/** Fixed SSH policy, shared by controller and native activation validation. */

const name = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;


export async function runCustomerGuestCommand(
  executable: string,
  args: readonly string[],
  assertLive: () => Promise<void>,
  signal: AbortSignal,
  timeoutMs = 120000,
  phase: 'command' | 'keepawake' | 'prepare-install' | 'install' = 'command'
): Promise<void> {
  await assertLive();
  if (signal.aborted) throw new Error('Customer guest activation revoked');
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, [...args], { stdio: ['ignore','ignore','pipe'], signal });
    const stderrHash = createHash('sha256');
    let noSpace=false,stderrTail='',installLines='',installerError='';let installStep:CustomerGuestAppInstallStep|undefined;
    child.stderr!.on('data', bytes => {stderrHash.update(bytes);const text=stderrTail+bytes.toString();
      noSpace ||= text.includes('No space left on device');stderrTail=text.slice(-64);
      if (phase === 'install') installerError = (installerError + bytes.toString()).slice(-16384);
      installLines+=bytes.toString();if(installLines.length>4096)installLines='';let end:number;
      while((end=installLines.indexOf('\n'))>=0){const line=installLines.slice(0,end);installLines=installLines.slice(end+1);try{const value=JSON.parse(line);
        if(Object.keys(value).sort().join(',')==='kind,status,step'&&value.kind==='aglit-customer-guest-install-failed-v1'&&Number.isInteger(value.status)&&value.status>0&&value.status<=255)installStep=parseCustomerGuestAppInstallStep(value.step);
      }catch{}}
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', (code, childSignal) => {
      clearTimeout(timer);
      code === 0 ? resolve() : reject(Object.assign(new Error((phase === 'prepare-install' && code === 73 || phase === 'install' && noSpace)
        ? 'Mini computer disk space is insufficient for installation' : phase==='install'&&installStep ? 'Customer guest app install failed: '+installStep : phase === 'command'
        ? 'Customer guest command failed' : `Customer guest command failed: ${phase}`),{
        guestCommandFailure:{phase,status:code,signal:childSignal,stderrSha256:stderrHash.digest('hex'),...(phase === 'install' ? {stderrTail:redactCustomerGuestInstallError(installerError)} : {}),...(installStep?{installStep}:{})},
      }));
    });
  });
  await assertLive();
}

/** Private copy and hash the same bytes consumed by Tart/SSH, preventing source replacement. */
export async function stageCustomerGuestArtifact(
  artifact: CustomerGuestArtifact,
  directory: string,
  filename: string
): Promise<string> {
  if (!path.isAbsolute(artifact.file) || !/^[a-f0-9]{64}$/.test(artifact.sha256) ||
      !name.test(filename)) throw new Error('Invalid customer guest artifact');
  const input = await fs.promises.open(artifact.file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    if (!(await input.stat()).isFile()) throw new Error('Guest artifact must be a regular file');
    const staged = path.join(directory, filename);
    const hash = createHash('sha256');
    await pipeline(
      input.createReadStream(),
      new Transform({ transform(chunk, _encoding, callback) { hash.update(chunk); callback(null, chunk); } }),
      fs.createWriteStream(staged, { flags: 'wx', mode: 0o600 })
    );
    if (hash.digest('hex') !== artifact.sha256) {
      await fs.promises.unlink(staged);
      throw new Error('Customer guest artifact digest mismatch');
    }
    return staged;
  } catch(error) {
    if(error instanceof Error && Object.getOwnPropertyDescriptor(error,'code')?.value==='ENOSPC')
      throw Error('Mac disk space is insufficient for installation');
    throw error;
  } finally {
    await input.close();
  }
}

/** Fresh Apple restore only: deliberately no clone/import path for fleet images or profiles.
 * The native resolver verifies Apple IPSW provenance and explicit restore consent before this call.
 * OS setup and fresh SSH key enrollment remain separate, before activation can be issued.
 */
export async function restoreCustomerMacGuest(
  vmId: string,
  appleIpsw: CustomerGuestArtifact,
  assertLive: () => Promise<void>,
  signal: AbortSignal,
  journal: CustomerGuestRestoreJournal,
  tartExecutable = 'tart'
): Promise<{ restoreId: string }> {
  if (!name.test(vmId)) throw new Error('Invalid customer VM name');
  await assertLive();
  const receipt = await journal.begin(vmId, appleIpsw.sha256);
  let directory: string | undefined;
  try {
    directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'aglit-customer-restore-'));
    const ipsw = await stageCustomerGuestArtifact(appleIpsw, directory, 'restore.ipsw');
    // Tart create refuses an existing VM. Never delete, overwrite or borrow a fleet VM.
    await runCustomerGuestCommand(tartExecutable, ['create', vmId, '--from-ipsw', ipsw], assertLive, signal, 1800000);
    await journal.finish(receipt, 'created');
    return { restoreId: receipt.restoreId };
  } catch (error) {
    try { await journal.finish(receipt, 'interrupted'); }
    catch (journalError) {
      throw new AggregateError([error, journalError], 'Customer restore interrupted; durable receipt needs reconciliation');
    }
    throw error;
  } finally {
    if (directory) await fs.promises.rm(directory, { recursive: true, force: true });
  }
}

/** Fixed guest-side install/start program. No account/SDK/provider credentials are transferred. */
function customerGuestRuntimeEnvironment(apiPort:number):Record<string,string> {
  return {SERVER_PORT:String(apiPort),AGLIT_LOCAL_GUEST:'1',AGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED:'0',
    AGLIT_REMOTE_ACCESS_ENABLED:'0',AGLIT_REMOTE_ACCESS_DEVICE_ID:'',AGLIT_MANAGED_DEVICE_ID:'',
    AGLIT_MANAGED_DEVICE:'0',AGLIT_MANAGED_RUNTIME:'0',AGLIT_RUNTIME_MODE:'production',NODE_ENV:'production',
    AGLIT_API_SDK_IPC_CONFIG_PATH:'',AGLIT_SDK_IPC_CONFIG_PATH:'',AGLIT_SDK_IPC_DIR:'',
    AGLIT_DEPLOY_GENERATION_ID:'',AGLIT_RUNTIME_SUPERVISOR_MAIN_PORT:''};
}

type CustomerGuestRepairOwner = Readonly<{installationId:string;hostBinding:string;vmId:string;enrollmentRevision:string}>;
type CustomerGuestInitialRepair = Readonly<{originalIdentity:Readonly<CustomerGuestArchiveIdentity>;originalBaseline:CustomerGuestBaseline;owner:CustomerGuestRepairOwner}>;

/** No SDK authorization is manufactured here. This fixed native read checks the
 * original private owner and, before replacement, absence of configured work. */
function customerGuestRepairGuard(owner:CustomerGuestRepairOwner,idle:boolean):string {
  const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  if(!owner||Object.keys(owner).sort().join(',')!=='enrollmentRevision,hostBinding,installationId,vmId'||
    ![owner.installationId,owner.enrollmentRevision].every(value=>uuid.test(value))||!name.test(owner.vmId)||!/^customer-mac:[a-f0-9]{64}$/.test(owner.hostBinding))throw Error('Original unconfigured guest owner required');
  const program=String.raw`import os,sys,json,stat,sqlite3
expected=json.loads(sys.argv[1]);idle=sys.argv[2]=='1';uid=os.getuid()
root=os.path.join(os.path.expanduser('~'),'Library/Application Support/Aglit Customer Guest/profile')
def stamp(s): return (s.st_dev,s.st_ino,s.st_uid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
def directory(p,private=False):
 s=os.lstat(p)
 if not stat.S_ISDIR(s.st_mode) or stat.S_ISLNK(s.st_mode) or s.st_uid!=uid or s.st_mode&(0o077 if private else 0o022) or os.path.realpath(p)!=p: raise RuntimeError('Original private guest profile required')
for d in [os.path.dirname(root),root]: directory(d,True)
def read(relative,maximum):
 p=os.path.join(root,relative);parent=os.path.dirname(p)
 while parent!=root: directory(parent);parent=os.path.dirname(parent)
 fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW)
 try:
  s=os.fstat(fd)
  if not stat.S_ISREG(s.st_mode) or s.st_uid!=uid or s.st_nlink!=1 or s.st_mode&0o077 or not 0<s.st_size<=maximum or os.path.realpath(p)!=p: raise RuntimeError('Original private guest record required')
  b=os.read(fd,maximum+1)
  if len(b)!=s.st_size or stamp(s)!=stamp(os.fstat(fd)) or stamp(s)!=stamp(os.lstat(p)): raise RuntimeError('Original guest record changed')
  return b
 finally: os.close(fd)
owner=json.loads(read('native-local-owner.json',4096))
if owner!={'kind':'customer-local-guest-owner-v1',**expected,'guestUid':uid}: raise RuntimeError('Original unconfigured guest owner required')
if idle:
 dbfile=os.path.join(root,'storage-v2.sqlite');st=os.lstat(dbfile)
 if not stat.S_ISREG(st.st_mode) or stat.S_ISLNK(st.st_mode) or st.st_uid!=uid or st.st_nlink!=1 or st.st_mode&0o022 or os.path.realpath(dbfile)!=dbfile: raise RuntimeError('Original guest database required')
 for suffix in ['-wal','-shm']:
  try:
   side=os.lstat(dbfile+suffix)
   if not stat.S_ISREG(side.st_mode) or stat.S_ISLNK(side.st_mode) or side.st_uid!=uid or side.st_nlink!=1 or side.st_mode&0o022: raise RuntimeError('Original guest database sidecar required')
  except FileNotFoundError: pass
 db=sqlite3.connect('file:'+dbfile+'?mode=ro',uri=True,timeout=1)
 try:
  db.execute('BEGIN')
  if db.execute('SELECT 1 FROM storage_entries WHERE namespace=? AND key=? AND deleted=0 LIMIT 1',('customer-local-guest-configuration-v1','agent')).fetchone(): raise RuntimeError('Configured guest app cannot be replaced during setup')
  row=db.execute('SELECT CASE WHEN length(CAST(value AS BLOB))<=4194304 THEN value ELSE NULL END FROM storage_entries WHERE namespace=? AND key=? AND deleted=0',('deploy','runtime-generations')).fetchone()
  if not row or not isinstance(row[0],str) or not 0<len(row[0].encode())<=4194304: raise RuntimeError('Original guest runtime state required')
  state=json.loads(row[0])
 finally: db.close()
 if (st.st_dev,st.st_ino,st.st_uid,st.st_mode,st.st_nlink)!=(lambda s:(s.st_dev,s.st_ino,s.st_uid,s.st_mode,s.st_nlink))(os.lstat(dbfile)): raise RuntimeError('Original guest database changed')
 if not isinstance(state,dict) or any(k not in ['rollbackGenerationId','activeGenerationId','generations','lastPromotedGeneration','sessionPins','updatedAt','revision'] for k in state): raise RuntimeError('Original closed guest runtime state required')
 generations=state.get('generations');pins=state.get('sessionPins')
 if state.get('activeGenerationId','unknown') is not None or not isinstance(generations,dict) or len(generations)>128 or pins!={} or state.get('lastPromotedGeneration') is not None: raise RuntimeError('Original idle guest runtime required')
 pids=[]
 for key,g in generations.items():
  if not isinstance(g,dict) or g.get('id')!=key or g.get('status') not in ['starting','failed','stopped'] or g.get('connectedWebRtcPeerSessionIds',[])!=[]: raise RuntimeError('Guest runtime work must finish before repair')
  pid=g.get('pid')
  if pid is not None:
   if type(pid) is not int or pid<=1: raise RuntimeError('Original guest process identity required')
   pids.append(pid)
 # PathManager.getActiveProviderInvocationsDir in the admitted original build.
 import subprocess
 override=subprocess.run(['/bin/launchctl','getenv','AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR'],capture_output=True,timeout=5)
 if override.returncode not in [0,1] or override.stdout.strip() or os.environ.get('AGLIT_ACTIVE_PROVIDER_INVOCATIONS_DIR'): raise RuntimeError('Original guest invocation registry required')
 jobs=os.path.join(root,'runtime/active-provider-invocations')
 if os.path.lexists(jobs):
  directory(os.path.dirname(jobs));directory(jobs)
  identity=lambda s:(s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink,s.st_mtime_ns,s.st_ctime_ns)
  before=identity(os.lstat(jobs))
  with os.scandir(jobs) as entries:
   for entry in entries:
    # Released provider claims leave this fixed directory, never claim files.
    if entry.name!='launch-claims': raise RuntimeError('Guest provider work must finish before repair')
    directory(entry.path);claim=identity(os.lstat(entry.path))
    with os.scandir(entry.path) as claims:
     if next(claims,None) is not None: raise RuntimeError('Guest provider work must finish before repair')
    if identity(os.lstat(entry.path))!=claim: raise RuntimeError('Original invocation registry changed')
  if identity(os.lstat(jobs))!=before: raise RuntimeError('Original invocation registry changed')
 if json.loads(read('native-local-owner.json',4096))!=owner: raise RuntimeError('Original guest owner changed')
 print(' '.join(str(pid) for pid in pids))
`;
  return '/usr/bin/python3 -I -c '+shellQuote(program)+' '+shellQuote(JSON.stringify(owner))+' '+(idle?'1':'0');
}

export function customerGuestInstallCommand(vmId: string, teamId: string, archiveSha256: string, apiPort = 49117, nativeBaseline?: CustomerGuestBaseline, repair?:CustomerGuestInitialRepair, streamed?:Readonly<CustomerGuestArchiveIdentity>,verifyOnly=false): string {
  if (!name.test(vmId) || !/^[A-Z0-9]{10}$/.test(teamId) ||
      !/^[a-f0-9]{64}$/.test(archiveSha256) || !Number.isInteger(apiPort) || apiPort < 1 || apiPort > 65535)
    throw new Error('Invalid guest install attestation');
  const baseline = nativeBaseline && admittedCustomerGuestBaseline(nativeBaseline);
  if (baseline && (baseline.sha256 !== archiveSha256 || baseline.publisherTeamId !== teamId)) throw new Error('Native baseline archive binding differs');
  const gitBaseline = baseline?.kind === 'aglit-customer-native-guest-baseline-v1' ? baseline : undefined;
  const label = 'ai.aglit.customer-guest.' + vmId;
  if(repair&&(!baseline||repair.owner.vmId!==vmId||!admittedCustomerGuestBaseline(repair.originalBaseline))||streamed&&!repair||verifyOnly&&!streamed)throw Error('Admitted initial guest repair required');
  const streamReceipt=streamed&&repair?JSON.stringify({kind:'aglit-initial-desktop-repair-stream-v1',owner:repair.owner,targetSha256:archiveSha256}):undefined;
  const phase=(step:CustomerGuestAppInstallStep)=>'install_phase='+step;
  const failureReport='printf '+shellQuote('{"kind":"aglit-customer-guest-install-failed-v1","step":"%s","status":%s}\n')+' "$install_phase" "$result" >&2';
  return [
    'set -eu',phase('environment'),
    'trap '+shellQuote('result=$?; trap - EXIT; if test "$result" != 0; then '+failureReport+'; fi; exit "$result"')+' EXIT',
    'umask 077',
    'test ! -e "$HOME/Library/Application Support/Aglit AI/app-rsa-key.pem"',
    'test -z "${AGLIT_MANAGED_DEVICE_ID-}${AGLIT_REMOTE_ACCESS_DEVICE_ID-}${AGLIT_DEPLOY_GENERATION_ID-}"',
    'case "${AGLIT_MANAGED_DEVICE-0}:${AGLIT_MANAGED_RUNTIME-0}" in 0:0|false:false|:) ;; *) exit 1;; esac',
    'root="$HOME/Library/Application Support/Aglit Customer Guest"',
    'test ! -L "$root"',
    ...(verifyOnly?['test -d "$root"']:['mkdir -p "$root"']),
    'test "$(stat -f %u "$root")" = "$(id -u)"',
    ...(!verifyOnly?['chmod 700 "$root"']:[]),
    'profile="$root/profile"',
    'test ! -L "$profile"',
    ...(verifyOnly?['test -d "$profile"']:['if test -e "$profile"; then test -d "$profile"; test "$(stat -f %u "$profile")" = "$(id -u)"; else mkdir -m 700 "$profile"; fi','chmod 700 "$profile"']),
    'archive="$root/incoming.zip"',
    ...(!streamed?['test ! -L "$archive"','test "$(shasum -a 256 "$archive" | cut -d " " -f 1)" = ' + shellQuote(archiveSha256)]:[]),
    ...(repair?['stage="$root/initial-desktop-repair-'+archiveSha256+'"',...(streamed?['test -d "$stage"; test ! -L "$stage"; test "$(stat -f %u "$stage")" = "$(id -u)"; test "$(stat -f %Lp "$stage")" = 700']:['test ! -e "$stage"; test ! -L "$stage"','mkdir -m 700 "$stage"'])]:['stage="$(mktemp -d "$root/install.XXXXXX")"']),
    phase('stream-receipt'),
    ...(streamed?['/usr/bin/python3 -I -c '+shellQuote('import os,sys,stat,json; p=sys.argv[1]; fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW); s=os.fstat(fd); assert stat.S_ISREG(s.st_mode) and s.st_uid==os.getuid() and s.st_nlink==1 and s.st_mode&0o777==0o600 and 0<s.st_size<=4096; b=os.read(fd,4097); assert len(b)==s.st_size and json.loads(b)==json.loads(sys.argv[2]); a=os.fstat(fd); n=os.lstat(p); assert (s.st_dev,s.st_ino,s.st_mtime_ns,s.st_ctime_ns,s.st_size)==(a.st_dev,a.st_ino,a.st_mtime_ns,a.st_ctime_ns,a.st_size)==(n.st_dev,n.st_ino,n.st_mtime_ns,n.st_ctime_ns,n.st_size); os.close(fd)')+' "$stage/stream-receipt.json" '+shellQuote(streamReceipt!)]:[]),
    ...(verifyOnly?['test ! -e "$stage/repair-receipt.json"; test ! -L "$stage/repair-receipt.json"']:[]),
    ...(!verifyOnly?[
    'complete=0; candidate_verified=0',
    'app_replaced=0; previous_stopped=0',
    'finish_install() {',
    '  result=$?; trap - EXIT; set +e',
    '  if test "$result" != 0; then '+failureReport+'; fi',
    '  if test "$complete" = 0; then',
    '    if test "$app_replaced" = 1; then',
    '      launchctl bootout "gui/$uid/' + label + '" >/dev/null 2>&1',
    '      rm -rf "$installed" || exit 1',
    '      if test -d "$stage/previous.app"; then mv "$stage/previous.app" "$installed" || exit 1; fi',
    '      if test -f "$stage/previous.plist"; then cp -p "$stage/previous.plist" "$plist" || exit 1; else rm -f "$plist" || exit 1; fi',
    '    fi',
    '    if test "$previous_stopped" = 1; then launchctl bootstrap "gui/$uid" "$plist" || result=1; fi',
    '  fi',
    ...(repair ? ['  if test "$complete" = 0; then '+(streamed?'if test "$candidate_verified" = 1 && test "$app_replaced" = 0; then rm -f "$stage/repair-receipt.json" "$stage/previous.plist" || exit 1; else rm -rf "$stage" || exit 1; fi':'rm -rf "$stage" || exit 1')+'; fi'+(streamed?'':'; rm -f "$archive" || exit 1')] : ['  rm -rf "$stage" || exit 1; rm -f "$archive" || exit 1']),
    '  exit "$result"',
    '}',
    'trap finish_install EXIT',phase('stage-receipt'),
    ...(repair?['/usr/bin/python3 -I -c '+shellQuote('import os,sys; fd=os.open(sys.argv[1],os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600); os.write(fd,sys.argv[2].encode()); os.fsync(fd); os.close(fd)')+' "$stage/repair-receipt.json" '+shellQuote(JSON.stringify({kind:'aglit-initial-desktop-repair-backup-v1',owner:repair.owner,originalSha256:repair.originalBaseline.sha256,targetSha256:archiveSha256}))]:[]),
    ...(!streamed?['/usr/bin/ditto -x -k "$archive" "$stage"']:[]),
    ]:[]),
    'test ! -e "$stage/previous.app"; test ! -L "$stage/previous.app"',
    'test ! -e "$stage/previous.plist"; test ! -L "$stage/previous.plist"',
    'bundle="$stage/Aglit AI.app"',phase('target-hashes'),
    ...(streamed?Object.entries({'Contents/_CodeSignature/CodeResources':streamed.resourcesSha256,'Contents/Resources/app.asar':streamed.asarSha256,['Contents/MacOS/'+streamed.executable]:streamed.executableSha256}).map(([relative,digest])=>'test ! -L "$bundle/"'+shellQuote(relative)+'; test "$(/usr/bin/shasum -a 256 "$bundle/"'+shellQuote(relative)+' | /usr/bin/cut -d " " -f 1)" = '+shellQuote(digest)):[]),
    phase('target-publisher'),
    '/usr/bin/codesign --verify --deep --strict -R ' + shellQuote('=anchor apple generic and certificate leaf[subject.OU] = "' + teamId + '"') + ' "$bundle"',
    phase('target-baseline'),
    'test "$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$bundle/Contents/Info.plist")" = ai.aglit.desktop',
    ...(baseline ? [
      'test "$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$bundle/Contents/Info.plist")" = ' + shellQuote(baseline.version),
      'native="$bundle/Contents/Resources/app.asar.unpacked"',
      'info="$native/dist-electron/desktop-app/build-info.json"',
      'test -f "$info"; test ! -L "$info"',
      ...Object.entries({ gitCommit: baseline.sourceCommit, fingerprint: baseline.baselineFingerprint,
        ...(gitBaseline ? { runtimeReleaseKeyId: gitBaseline.runtimeReleaseKeyId, runtimeReleaseFeedUrl: gitBaseline.runtimeReleaseFeedUrl } : {}) }).map(([field, value]) =>
        'test "$(/usr/bin/plutil -extract ' + field + ' raw -o - "$info")" = ' + shellQuote(value)),
      'test "$(/usr/bin/plutil -extract dirty raw -o - "$info")" = false',
      ...(gitBaseline ? [
        'git="$native/dist-electron/runtime/git/bin/git"; test -f "$git"; test ! -L "$git"; test -x "$git"',
        'test "$(/usr/bin/shasum -a 256 "$git" | /usr/bin/cut -d " " -f 1)" = ' + shellQuote(gitBaseline.portableGitSha256),
        '/usr/bin/codesign --verify --strict "$git"',
        'test -f "$native/dist-electron/desktop-app/electron/runtime-supervisor.js"',
      ] : []),
      'test -f "$native/dist-electron/desktop-app/electron/customer-mac-model-admission.js"',
    ] : []),
    'executable="$(/usr/libexec/PlistBuddy -c "Print :CFBundleExecutable" "$bundle/Contents/Info.plist")"',
    'case "$executable" in ""|*/*|*..*) exit 1;; esac',
    ...(verifyOnly?['exit 0']:['candidate_verified=1']),
    'installed="$root/Aglit AI.app"',
    'plist="$root/runtime.plist"',
    'test ! -L "$installed"; test ! -L "$plist"',
    'uid="$(id -u)"',
    phase('backup-runtime'),
    'if test -e "$plist"; then cp -p "$plist" "$stage/previous.plist"; fi',
    ...(repair ? [phase('original-attestation'),
      customerGuestExistingAppCommand(vmId,teamId,repair.originalIdentity,apiPort,repair.originalBaseline,false),
      phase('idle-work'),
      'repair_pids="$('+customerGuestRepairGuard(repair.owner,true)+')"',
      phase('stop-original'),
      'if launchctl print "gui/$uid/'+label+'" >/dev/null 2>&1; then',
      '  repair_owner_pid="$(launchctl print "gui/$uid/'+label+'" | /usr/bin/awk '+shellQuote('$1=="pid" && $2=="=" {print $3; exit}')+')"',
      '  if test -n "$repair_owner_pid"; then',
      '    /usr/bin/python3 -I -c '+shellQuote('import os,sys,subprocess; p=int(sys.argv[1]); row=subprocess.check_output(["/bin/ps","-ww","-p",str(p),"-o","uid=,comm="],text=True).strip().split(None,1); assert p>1 and row==[str(os.getuid()),sys.argv[2]]')+' "$repair_owner_pid" "$installed/Contents/MacOS/"'+shellQuote(repair.originalIdentity.executable),
      '    repair_pids="$repair_pids $repair_owner_pid"',
      '  fi',
      '  previous_stopped=1; launchctl bootout "gui/$uid/'+label+'"',
      'fi',
      phase('wait-original'),
      '/usr/bin/python3 -I -c '+shellQuote('import os,sys,time; values=sys.argv[1].split(); assert all(p.isdigit() and int(p)>1 for p in values); pids=[int(p) for p in values]; end=time.monotonic()+30\ndef alive(p):\n try: os.kill(p,0); return True\n except ProcessLookupError: return False\nwhile any(alive(p) for p in pids):\n if time.monotonic()>=end: sys.exit(1)\n time.sleep(0.1)')+' "$repair_pids"',
      phase('stopped-attestation'),
      customerGuestExistingAppCommand(vmId,teamId,repair.originalIdentity,apiPort,repair.originalBaseline,false),
      phase('stopped-idle'),customerGuestRepairGuard(repair.owner,true)+' >/dev/null',
    ] : []),
    'if launchctl print "gui/$uid/' + label + '" >/dev/null 2>&1; then',
    '  test -d "$installed"',
    '  test "$(/usr/libexec/PlistBuddy -c "Print :Label" "$plist")" = ' + shellQuote(label),
    '  program="$(/usr/libexec/PlistBuddy -c "Print :ProgramArguments:0" "$plist")"',
    '  case "$program" in "$root/Aglit AI.app/Contents/MacOS/"*) ;; *) exit 1;; esac',
    '  /usr/bin/codesign --verify --deep --strict -R ' + shellQuote('=anchor apple generic and certificate leaf[subject.OU] = "' + teamId + '"') + ' "$installed"',
    '  test ! -L "$installed/Contents/_CodeSignature/CodeResources"; test ! -L "$installed/Contents/Resources/app.asar"',
    '  /usr/bin/cmp -s "$installed/Contents/_CodeSignature/CodeResources" "$bundle/Contents/_CodeSignature/CodeResources"',
    '  /usr/bin/cmp -s "$installed/Contents/Resources/app.asar" "$bundle/Contents/Resources/app.asar"',
    '  /usr/bin/cmp -s "$installed/Contents/MacOS/$executable" "$bundle/Contents/MacOS/$executable"',
    '  complete=1',
    '  exit 0',
    'fi',
    phase('replace-app'),
    'if test -e "$installed"; then mv "$installed" "$stage/previous.app"; fi',
    'app_replaced=1',
    'mv "$bundle" "$installed"',
    phase('write-runtime'),
    'rm -f "$plist"',
    '/usr/bin/plutil -create xml1 "$plist"',
    '/usr/bin/plutil -insert Label -string ' + shellQuote(label) + ' "$plist"',
    '/usr/bin/plutil -insert ProgramArguments -json "[]" "$plist"',
    '/usr/bin/plutil -insert ProgramArguments.0 -string "$installed/Contents/MacOS/$executable" "$plist"',
    ...(baseline ? ['/usr/bin/plutil -insert ProgramArguments.1 -string --aglit-runtime-supervisor "$plist"'] : []),
    '/usr/bin/plutil -insert EnvironmentVariables -json "{}" "$plist"',
    ...Object.entries(customerGuestRuntimeEnvironment(apiPort)).map(([key, value]) => '/usr/bin/plutil -insert EnvironmentVariables.' + key + ' -string ' + shellQuote(value) + ' "$plist"'),
    ...(gitBaseline ? ['/usr/bin/plutil -insert EnvironmentVariables.PATH -string "$installed/Contents/Resources/app.asar.unpacked/dist-electron/runtime/git/bin:/usr/bin:/bin:/usr/sbin:/sbin" "$plist"'] : []),
    '/usr/bin/plutil -insert EnvironmentVariables.AGLIT_USER_DATA_PATH -string "$root/profile" "$plist"',
    '/usr/bin/plutil -insert EnvironmentVariables.AGLIT_ELECTRON_USER_DATA_PATH -string "$root/profile" "$plist"',
    '/usr/bin/plutil -insert RunAtLoad -bool YES "$plist"',
    '/usr/bin/plutil -insert KeepAlive -bool YES "$plist"',
    '/usr/bin/plutil -insert Umask -integer 63 "$plist"',
    phase('start-runtime'),
    'launchctl bootstrap "gui/$uid" "$plist"',
    'launchctl print "gui/$uid/' + label + '" >/dev/null',
    'complete=1',
  ].join('\n');
}

/** Reconnect verifies the exact admitted payload without another guest archive
 * or app copy. Version/build-info claims alone never admit an installed app. */
export function customerGuestExistingAppCommand(vmId:string,teamId:string,identity:Readonly<CustomerGuestArchiveIdentity>,apiPort=49117,nativeBaseline?:CustomerGuestBaseline,resume=true):string {
  if(!name.test(vmId)||!/^[A-Z0-9]{10}$/.test(teamId)||
    !/^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,127}$/.test(identity.executable)||identity.executable.includes('..')||
    ![identity.executableSha256,identity.asarSha256,identity.resourcesSha256].every(value=>/^[a-f0-9]{64}$/.test(value))||
    !Number.isInteger(apiPort)||apiPort<1||apiPort>65535)throw Error('Invalid guest reconnect attestation');
  const label='ai.aglit.customer-guest.'+vmId;
  const baseline=nativeBaseline&&admittedCustomerGuestBaseline(nativeBaseline);
  const spec=JSON.stringify({label,executable:identity.executable,supervisor:Boolean(baseline),
    portableGit:baseline?.kind==='aglit-customer-native-guest-baseline-v1',environment:customerGuestRuntimeEnvironment(apiPort)});
  const verifyPlist=String.raw`import os,sys,json,stat,plistlib
spec=json.loads(sys.argv[2]);root=os.path.join(os.path.expanduser('~'),'Library/Application Support/Aglit Customer Guest')
app=os.path.join(root,'Aglit AI.app');env=spec['environment'];env['AGLIT_USER_DATA_PATH']=os.path.join(root,'profile');env['AGLIT_ELECTRON_USER_DATA_PATH']=os.path.join(root,'profile')
if spec['portableGit']: env['PATH']=os.path.join(app,'Contents/Resources/app.asar.unpacked/dist-electron/runtime/git/bin')+':/usr/bin:/bin:/usr/sbin:/sbin'
expected={'Label':spec['label'],'ProgramArguments':[os.path.join(app,'Contents/MacOS',spec['executable'])]+(['--aglit-runtime-supervisor'] if spec['supervisor'] else []),'EnvironmentVariables':env,'RunAtLoad':True,'KeepAlive':True,'Umask':63}
fd=os.open(sys.argv[1],os.O_RDONLY|os.O_NOFOLLOW)
try:
 before=os.fstat(fd)
 if not stat.S_ISREG(before.st_mode) or before.st_uid!=os.getuid() or before.st_nlink!=1 or before.st_mode&0o077 or not 0<before.st_size<=32768: raise RuntimeError('Original customer runtime definition required')
 data=os.read(fd,32769);value=plistlib.loads(data)
 stamp=lambda s:(s.st_dev,s.st_ino,s.st_uid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
 if len(data)!=before.st_size or stamp(before)!=stamp(os.fstat(fd)) or stamp(before)!=stamp(os.lstat(sys.argv[1])) or value!=expected or type(value.get('RunAtLoad')) is not bool or type(value.get('KeepAlive')) is not bool: raise RuntimeError('Original customer runtime definition required')
finally: os.close(fd)
`;
  return [
    'set -eu',
    'test ! -e "$HOME/Library/Application Support/Aglit AI/app-rsa-key.pem"',
    'test -z "${AGLIT_MANAGED_DEVICE_ID-}${AGLIT_REMOTE_ACCESS_DEVICE_ID-}${AGLIT_DEPLOY_GENERATION_ID-}"',
    'case "${AGLIT_MANAGED_DEVICE-0}:${AGLIT_MANAGED_RUNTIME-0}" in 0:0|false:false|:) ;; *) exit 1;; esac',
    'root="$HOME/Library/Application Support/Aglit Customer Guest"',
    'test ! -L "$root"',
    'installed="$root/Aglit AI.app"',
    'test ! -L "$installed"',
    'if test ! -e "$installed"; then exit 75; fi',
    'test -d "$installed"',
    'test "$(stat -f %u "$root")" = "$(id -u)"',
    'test "$(stat -f %Lp "$root")" = 700',
    '/usr/bin/codesign --verify --deep --strict -R '+shellQuote('=anchor apple generic and certificate leaf[subject.OU] = "'+teamId+'"')+' "$installed"',
    'test "$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$installed/Contents/Info.plist")" = ai.aglit.desktop',
    'test "$(/usr/libexec/PlistBuddy -c "Print :CFBundleExecutable" "$installed/Contents/Info.plist")" = '+shellQuote(identity.executable),
    ...Object.entries({'Contents/_CodeSignature/CodeResources':identity.resourcesSha256,'Contents/Resources/app.asar':identity.asarSha256,
      ['Contents/MacOS/'+identity.executable]:identity.executableSha256}).flatMap(([file,hash])=>[
      'test ! -L "$installed/"'+shellQuote(file),
      'test "$(/usr/bin/shasum -a 256 "$installed/"'+shellQuote(file)+' | /usr/bin/cut -d " " -f 1)" = '+shellQuote(hash),
    ]),
    'plist="$root/runtime.plist"',
    'test -f "$plist"; test ! -L "$plist"',
    '/usr/bin/python3 -I -c '+shellQuote(verifyPlist)+' "$plist" '+shellQuote(spec),
    'uid="$(id -u)"',
    ...(resume?['if ! launchctl print "gui/$uid/'+label+'" >/dev/null 2>&1; then launchctl bootstrap "gui/$uid" "$plist"; fi','launchctl print "gui/$uid/'+label+'" >/dev/null']:[]),
  ].join('\n');
}

/** Resume only the exact installed publisher payload and original launchd
 * definition. A completed guest is never reinstalled by reconnect. */
export async function resumeCustomerGuestApp(
  vmId:string,appArchive:CustomerGuestArtifact,teamId:string,sshArgs:readonly string[],destination:string,
  assertLive:()=>Promise<void>,signal:AbortSignal,apiPort=49117
):Promise<void>{
  if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}@(10\.|192\.168\.)[0-9.]+$/.test(destination))
    throw new Error('Customer guest requires enrolled private SSH transport');
  await assertLive();
  if(appArchive.cliBootstrap){
    if(appArchive.nativeBaseline||appArchive.sha256!==appArchive.cliBootstrap.archiveSha256)throw Error('Original CLI artifact required');
    await runCustomerGuestCommand('ssh',[...sshArgs,destination,customerMacCliBootstrapCommand(vmId,appArchive.cliBootstrap)],assertLive,signal,31*60000,'install');return;
  }
  const identity=await customerGuestArchiveIdentity(appArchive.file,appArchive.sha256);
  await runCustomerGuestCommand('ssh',[...sshArgs,destination,customerGuestExistingAppCommand(vmId,teamId,identity,apiPort,appArchive.nativeBaseline)],assertLive,signal,120000,'install');
}

export async function installCustomerGuestApp(
  vmId: string,
  appArchive: CustomerGuestArtifact,
  teamId: string,
  sshArgs: readonly string[],
  destination: string,
  assertLive: () => Promise<void>,
  signal: AbortSignal,
  apiPort = 49117
): Promise<void> {
  // Destination and SSH args are built by the controller from enrolled settings, not shell payloads.
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}@(10\.|192\.168\.)[0-9.]+$/.test(destination))
    throw new Error('Customer guest requires enrolled private SSH transport');
  if(appArchive.cliBootstrap){
    if(appArchive.nativeBaseline||appArchive.sha256!==appArchive.cliBootstrap.archiveSha256)throw Error('Original CLI artifact required');
    await transferCustomerGuestApp(appArchive,appArchive.cliBootstrap,customerMacCliBootstrapCommand(vmId,appArchive.cliBootstrap),sshArgs,destination,assertLive,signal,31*60000);return;
  }
  const command = customerGuestInstallCommand(vmId, teamId, appArchive.sha256, apiPort, appArchive.nativeBaseline);
  await assertLive();
  const identity=await customerGuestArchiveIdentity(appArchive.file,appArchive.sha256);
  try {
    await runCustomerGuestCommand('ssh',[...sshArgs,destination,customerGuestExistingAppCommand(vmId,teamId,identity,apiPort,appArchive.nativeBaseline)],assertLive,signal,120000,'install');
    return;
  } catch(error) {
    // Only absence admits fresh installation. Changed or unverifiable apps
    // preserve their original runtime, data and account state.
    if(!(error instanceof Error)||Object.getOwnPropertyDescriptor(error,'guestCommandFailure')?.value?.status!==75)throw error;
  }
  await transferCustomerGuestApp(appArchive,identity,command,sshArgs,destination,assertLive,signal);
}

/** Read-only preflight before Host-owned disk growth for an unfinished setup.
 * The existing attestation and idle-work guard never resume or replace the app. */
export async function assertUnconfiguredCustomerGuestAppForRepair(deps:{
  enrollment:Readonly<NativeCustomerGuestEnrollment>;sshArgs:readonly string[];
  destination:string;assertLive():Promise<void>;signal:AbortSignal;
}):Promise<void>{
  const {enrollment,sshArgs,destination,assertLive,signal}=deps;
  if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}@(10\.|192\.168\.)[0-9.]+$/.test(destination)||!enrollment.artifact.nativeBaseline)
    throw Error('Original admitted guest repair transport required');
  const baseline=admittedCustomerGuestBaseline(enrollment.artifact.nativeBaseline);
  if(baseline.publisherTeamId!==enrollment.publisherTeamId||baseline.sha256!==enrollment.artifact.sha256)
    throw Error('Original admitted guest repair baseline required');
  await assertLive();
  const identity=await customerGuestArchiveIdentity(enrollment.artifact.file,enrollment.artifact.sha256);
  const {vmId,guestApiPort}=enrollment.options;
  const owner={installationId:enrollment.owner.installationId,hostBinding:enrollment.owner.hostBinding,vmId,enrollmentRevision:enrollment.revision};
  await runCustomerGuestCommand('ssh',[...sshArgs,destination,
    customerGuestExistingAppCommand(vmId,enrollment.publisherTeamId,identity,guestApiPort,baseline,false)+'\n'+customerGuestRepairGuard(owner,true)+' >/dev/null'],
    assertLive,signal,120000,'prepare-install');
}

/** Native custody only. The caller durably records the admitted old/next
 * artifacts and refuses a local completion receipt before and after this call. */
export async function repairUnconfiguredCustomerGuestApp(deps:{
  enrollment:Readonly<NativeCustomerGuestEnrollment>;nextArtifact:CustomerGuestArtifact;
  sshArgs:readonly string[];destination:string;assertLive():Promise<void>;signal:AbortSignal;
}):Promise<void>{
  const {enrollment,nextArtifact,sshArgs,destination,assertLive,signal}=deps;
  const {vmId,guestApiPort:apiPort}=enrollment.options,teamId=enrollment.publisherTeamId;
  if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}@(10\.|192\.168\.)[0-9.]+$/.test(destination)||!enrollment.artifact.nativeBaseline||!nextArtifact.nativeBaseline)
    throw Error('Original admitted guest repair transport required');
  const originalBaseline=admittedCustomerGuestBaseline(enrollment.artifact.nativeBaseline),nextBaseline=admittedCustomerGuestBaseline(nextArtifact.nativeBaseline);
  if(originalBaseline.publisherTeamId!==teamId||nextBaseline.publisherTeamId!==teamId||nextBaseline.sha256!==nextArtifact.sha256||originalBaseline.sha256!==enrollment.artifact.sha256||nextBaseline.sourceCommit===originalBaseline.sourceCommit)
    throw Error('Distinct admitted guest repair baseline required');
  const owner={installationId:enrollment.owner.installationId,hostBinding:enrollment.owner.hostBinding,vmId,enrollmentRevision:enrollment.revision};
  await assertLive();
  // A Host may have committed the original artifact before the guest ever
  // received an app. Only provable absence and an empty private profile admit
  // the ordinary first installer; any existing user data keeps strict repair.
  const firstInstallProof=String.raw`import os,stat,sys
home=os.path.expanduser('~');uid=os.getuid()
root=os.path.join(home,'Library/Application Support/Aglit Customer Guest')
for directory in [home,os.path.join(home,'Library'),os.path.join(home,'Library/Application Support'),root]:
 if directory==root and not os.path.lexists(directory): continue
 s=os.lstat(directory)
 if not stat.S_ISDIR(s.st_mode) or stat.S_ISLNK(s.st_mode) or s.st_uid!=uid or s.st_mode&(0o077 if directory==root else 0o022) or os.path.realpath(directory)!=directory: sys.exit(1)
if os.path.lexists(os.path.join(root,'Aglit AI.app')): sys.exit(1)
profile=os.path.join(root,'profile')
if not os.path.lexists(profile): sys.exit(0)
s=os.lstat(profile)
if not stat.S_ISDIR(s.st_mode) or stat.S_ISLNK(s.st_mode) or s.st_uid!=uid or s.st_mode&0o077 or os.path.realpath(profile)!=profile: sys.exit(1)
with os.scandir(profile) as entries:
 if next(entries,None) is not None: sys.exit(1)
`;
  let firstInstall=false;
  try{
    await runCustomerGuestCommand('ssh',[...sshArgs,destination,'/usr/bin/python3 -I -c '+shellQuote(firstInstallProof)],assertLive,signal,15000,'prepare-install');
    firstInstall=true;
  }catch(error){if(signal.aborted)throw error;await assertLive();}
  if(firstInstall){await installCustomerGuestApp(vmId,nextArtifact,teamId,sshArgs,destination,assertLive,signal,apiPort);return;}
  const nextIdentity=await customerGuestArchiveIdentity(nextArtifact.file,nextArtifact.sha256);
  // A previous successful transaction can precede the Host's record commit.
  // Verify and resume those exact new bytes; never replace them a second time.
  try{
    await runCustomerGuestCommand('ssh',[...sshArgs,destination,
      customerGuestRepairGuard(owner,false)+'\n'+customerGuestExistingAppCommand(vmId,teamId,nextIdentity,apiPort,nextBaseline)],assertLive,signal,120000,'install');
    return;
  }catch(error){
    if(signal.aborted)throw error;
    await assertLive();
  }
  const originalIdentity=await customerGuestArchiveIdentity(enrollment.artifact.file,enrollment.artifact.sha256);
  const repair={originalIdentity,originalBaseline,owner};
  const preflight=customerGuestExistingAppCommand(vmId,teamId,originalIdentity,apiPort,originalBaseline,false)+'\n'+customerGuestRepairGuard(owner,true)+' >/dev/null';
  await runCustomerGuestCommand('ssh',[...sshArgs,destination,preflight],assertLive,signal,120000,'prepare-install');
  let staged=false;
  try{await runCustomerGuestCommand('ssh',[...sshArgs,destination,customerGuestInstallCommand(vmId,teamId,nextArtifact.sha256,apiPort,nextBaseline,repair,nextIdentity,true)],assertLive,signal,120000,'prepare-install');staged=true;}
  catch(error){if(signal.aborted)throw error;await assertLive();}
  if(!staged)await stageStreamedCustomerGuestRepair({archive:nextArtifact.file,sha256:nextArtifact.sha256,owner,sshArgs,destination,preflight,assertLive,signal});
  const command=customerGuestInstallCommand(vmId,teamId,nextArtifact.sha256,apiPort,nextBaseline,repair,nextIdentity);
  await runCustomerGuestCommand('ssh',[...sshArgs,destination,command],assertLive,signal,120000,'install');
}

async function transferCustomerGuestApp(appArchive:CustomerGuestArtifact,identity:Readonly<Pick<CustomerGuestArchiveIdentity,'archiveBytes'|'expandedBytes'>>,command:string,sshArgs:readonly string[],destination:string,assertLive:()=>Promise<void>,signal:AbortSignal,timeoutMs=120000):Promise<void>{
  await runCustomerGuestCommand('ssh', [...sshArgs, destination, customerMacGuestAwakeCommand], assertLive, signal, 120000, 'keepawake');
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'aglit-customer-app-'));
  try {
    const archive = await stageCustomerGuestArtifact(appArchive, directory, 'app.zip');
    const incomingName=appArchive.cliBootstrap?'incoming-cli-'+appArchive.sha256+'.zip':'incoming.zip';
    const cachedCheck='import os,sys,stat,hashlib; p=sys.argv[1]; exists=os.path.lexists(p); s=os.lstat(p) if exists else None; assert not exists or (stat.S_ISREG(s.st_mode) and s.st_nlink==1 and s.st_uid==os.getuid() and not(s.st_mode&63) and s.st_size==int(sys.argv[2]) and hashlib.sha256(open(p,"rb").read()).hexdigest()==sys.argv[3]); sys.exit(0 if exists else 3)';
    await runCustomerGuestCommand('ssh', [...sshArgs, destination,
      'set -eu; umask 077; root="$HOME/Library/Application Support/Aglit Customer Guest"; test ! -L "$root"; mkdir -p "$root"; test "$(stat -f %u "$root")" = "$(id -u)"; chmod 700 "$root"; '+
      (appArchive.cliBootstrap?'':'test ! -e "$root/incoming.zip"; test ! -L "$root/incoming.zip"; ')+
      '/usr/bin/python3 -c '+shellQuote('import os,sys; s=os.statvfs(sys.argv[1]); sys.exit(0 if s.f_bavail*s.f_frsize >= int(sys.argv[2]) else 73)')+' "$root" '+shellQuote(String(identity.archiveBytes+identity.expandedBytes+256*1024**2))],
      assertLive, signal, 120000, 'prepare-install');
    let present=false;
    if(appArchive.cliBootstrap){
      try{
        await runCustomerGuestCommand('ssh',[...sshArgs,destination,'/usr/bin/python3 -I -c '+shellQuote(cachedCheck)+' "$HOME/Library/Application Support/Aglit Customer Guest/'+incomingName+'" '+shellQuote(String(identity.archiveBytes))+' '+shellQuote(appArchive.sha256)],assertLive,signal,120000,'prepare-install');
        present=true;
      }catch(error){
        // Only an absent cache entry permits transfer. Invalid existing bytes,
        // transport errors and revocation must retain their original failure.
        if(signal.aborted||(error as {guestCommandFailure?:{status:number}}).guestCommandFailure?.status!==3)throw error;
        await assertLive();
      }
    }
    // Stream the archive via SSH to a fixed path; no remote scp path interpretation.
    await assertLive();
    if (signal.aborted) throw new Error('Customer guest activation revoked');
    if(!present)await new Promise<void>((resolve, reject) => {
      const partial=appArchive.cliBootstrap?incomingName+'.partial-'+randomUUID():incomingName;
      const finish=appArchive.cliBootstrap?'; /usr/bin/python3 -I -c '+shellQuote('import os,sys,stat,hashlib; p,d=sys.argv[1:3]; s=os.lstat(p); assert stat.S_ISREG(s.st_mode) and s.st_nlink==1 and s.st_uid==os.getuid() and not(s.st_mode&63) and s.st_size==int(sys.argv[3]) and hashlib.sha256(open(p,"rb").read()).hexdigest()==sys.argv[4]; os.link(p,d); os.unlink(p)')+' "$HOME/Library/Application Support/Aglit Customer Guest/'+partial+'" "$HOME/Library/Application Support/Aglit Customer Guest/'+incomingName+'" '+shellQuote(String(identity.archiveBytes))+' '+shellQuote(appArchive.sha256):'';
      const child = spawn('ssh', [...sshArgs, destination,
        'set -eC; umask 077; cat > "$HOME/Library/Application Support/Aglit Customer Guest/'+partial+'"'+finish],
        { stdio: ['pipe', 'ignore', 'ignore'], signal });
      const timer = setTimeout(() => child.kill('SIGKILL'), 120000);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error('Guest app transfer failed')); });
      void pipeline(fs.createReadStream(archive), child.stdin!).catch(error => { child.kill(); reject(error); });
    });
    await runCustomerGuestCommand('ssh', [...sshArgs, destination, command], assertLive, signal, timeoutMs, 'install');
  } finally {
    await fs.promises.rm(directory, { recursive: true, force: true });
  }
}

/** Cleanup capability for the original enrolled transport; never starts a service. */
export function customerGuestStopCommand(vmId: string): string {
  if (!name.test(vmId)) throw new Error('Invalid customer VM name');
  const label = 'ai.aglit.customer-guest.' + vmId;
  return [
    'set -eu',
    'root="$HOME/Library/Application Support/Aglit Customer Guest"',
    'test ! -L "$root"',
    customerMacCliStopCommand(vmId),
    'plist="$root/runtime.plist"',
    'uid="$(id -u)"',
    'if launchctl print "gui/$uid/' + label + '" >/dev/null 2>&1; then',
    '  test ! -L "$plist"',
    '  test "$(/usr/libexec/PlistBuddy -c "Print :Label" "$plist")" = ' + shellQuote(label),
    '  program="$(/usr/libexec/PlistBuddy -c "Print :ProgramArguments:0" "$plist")"',
    '  case "$program" in "$root/Aglit AI.app/Contents/MacOS/"*) ;; *) exit 1;; esac',
    '  launchctl bootout "gui/$uid/' + label + '"',
    'fi',
    'rm -f "$root/incoming.zip"',
  ].join('\n');
}
