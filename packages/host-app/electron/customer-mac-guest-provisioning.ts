import type { CustomerHostVmCloseIntent } from '../../host-setup-shared/src/contracts/customer-host-vm-lifecycle';
import { customerMacGuestAwakeCommand } from './customer-mac-guest-awake';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import type { LocalMacGuestOptions } from './local-mac-guest';
import type { CustomerGuestRestoreJournal } from './customer-guest-restore-journal';
import type { NativeCustomerGuestBaseline as CustomerGuestBaseline } from '../../host-setup-shared/src/contracts/customer-guest-baseline-contract';
import {admittedCustomerGuestBaseline} from './customer-development-guest-baseline';
import {parseCustomerDevelopmentGuestBaseline,type CustomerDevelopmentGuestBaseline} from '../../host-setup-shared/src/contracts/customer-development-guest-baseline';
import {customerGuestArchiveIdentity,type CustomerGuestArchiveIdentity} from './customer-guest-archive-identity';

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
}

/** Fixed SSH policy, shared by controller and native activation validation. */
export function customerGuestSshOptions(options: Readonly<LocalMacGuestOptions>, phase: 'control' | 'bootstrap' = 'control'): string[] {
  return [
    '-F', '/dev/null', '-T', '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'IdentityAgent=none',
    '-o', 'PasswordAuthentication=no', '-o', 'KbdInteractiveAuthentication=no',
    // No ambient forwarding configuration is read. Source-owned callers may add
    // their fixed -L/-R tunnel, so do not clear command-line forwarding here.
    '-o', 'ForwardAgent=no',
    // Bootstrap remains cancellable by its native owner; a slow cold guest
    // must not fail the installer at an arbitrary eight-second SSH handshake.
    '-o', 'BatchMode=yes', '-o', phase === 'bootstrap' ? 'ConnectTimeout=0' : 'ConnectTimeout=8', '-o', 'StrictHostKeyChecking=yes',
    // -o values use ssh_config parsing even when passed as one argv item.
    // Quote the known-hosts path and pass the identity as its own -i argument.
    '-o', `UserKnownHostsFile="${options.sshKnownHostsFile.replace(/["\\]/g, '\\$&')}"`,
    '-i', options.sshIdentityFile, '-o', 'IdentitiesOnly=yes',
    '-o', `HostKeyAlias=aglit-guest-${options.vmId}`,
  ];
}

const name = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
export const shellQuote = (value: string): string => "'" + value.replace(/'/g, "'\\''") + "'";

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
    let noSpace=false,stderrTail='';
    child.stderr!.on('data', bytes => {stderrHash.update(bytes);const text=stderrTail+bytes.toString();
      noSpace ||= text.includes('No space left on device');stderrTail=text.slice(-64);});
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', (code, childSignal) => {
      clearTimeout(timer);
      code === 0 ? resolve() : reject(Object.assign(new Error((phase === 'prepare-install' && code === 73 || phase === 'install' && noSpace)
        ? 'Mini computer disk space is insufficient for installation' : phase === 'command'
        ? 'Customer guest command failed' : `Customer guest command failed: ${phase}`),{
        guestCommandFailure:{phase,status:code,signal:childSignal,stderrSha256:stderrHash.digest('hex')},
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

type PreviousDevelopmentInstall = Readonly<{baseline:CustomerDevelopmentGuestBaseline;identity:Readonly<CustomerGuestArchiveIdentity>}>;
export function customerGuestInstallCommand(vmId: string, teamId: string, archiveSha256: string, apiPort = 49117, nativeBaseline?: CustomerGuestBaseline): string {
  return customerGuestInstallProgram(vmId,teamId,archiveSha256,apiPort,nativeBaseline);
}
function customerGuestInstallProgram(vmId: string, teamId: string, archiveSha256: string, apiPort: number, nativeBaseline?: CustomerGuestBaseline, previous?:PreviousDevelopmentInstall): string {
  if (!name.test(vmId) || !/^[A-Z0-9]{10}$/.test(teamId) ||
      !/^[a-f0-9]{64}$/.test(archiveSha256) || !Number.isInteger(apiPort) || apiPort < 1 || apiPort > 65535)
    throw new Error('Invalid guest install attestation');
  const baseline = nativeBaseline && admittedCustomerGuestBaseline(nativeBaseline);
  if (baseline && (baseline.sha256 !== archiveSha256 || baseline.publisherTeamId !== teamId)) throw new Error('Native baseline archive binding differs');
  const gitBaseline = baseline?.kind === 'aglit-customer-native-guest-baseline-v1' ? baseline : undefined;
  if(previous&&(!baseline||baseline.kind!=='aglit-local-development-guest-baseline-v1'||
      previous.baseline.developmentProfileId!==baseline.developmentProfileId||previous.baseline.publisherTeamId!==teamId))
    throw Error('Original development guest predecessor required');
  const previousCommand=previous&&customerGuestExistingAppProgram(vmId,teamId,previous.identity,apiPort,previous.baseline,false);
  const verifyPrevious=previousCommand&&'/bin/sh -e -c '+shellQuote(previousCommand);
  const waitForPrevious=String.raw`import os,subprocess,sys,time
prefix=sys.argv[1]+'/';uid=str(os.getuid());deadline=time.monotonic()+45
while True:
 lines=subprocess.check_output(['/bin/ps','-axww','-o','uid=,comm='],text=True).splitlines()
 if not lines: raise RuntimeError('Original guest process observation unavailable')
 running=False
 for line in lines:
  fields=line.strip().split(None,1)
  if len(fields)!=2 or not fields[0].lstrip('-').isdigit(): raise RuntimeError('Original guest process observation unavailable')
  if fields[0]==uid and fields[1].startswith(prefix): running=True
 if not running: break
 if time.monotonic()>=deadline: raise RuntimeError('Original guest runtime did not stop; original app is preserved')
 time.sleep(0.2)
`;
  const label = 'ai.aglit.customer-guest.' + vmId;
  return [
    'set -eu',
    'umask 077',
    'test ! -e "$HOME/Library/Application Support/Aglit AI/app-rsa-key.pem"',
    'test -z "${AGLIT_MANAGED_DEVICE_ID-}${AGLIT_REMOTE_ACCESS_DEVICE_ID-}${AGLIT_DEPLOY_GENERATION_ID-}"',
    'case "${AGLIT_MANAGED_DEVICE-0}:${AGLIT_MANAGED_RUNTIME-0}" in 0:0|false:false|:) ;; *) exit 1;; esac',
    'root="$HOME/Library/Application Support/Aglit Customer Guest"',
    'test ! -L "$root"',
    'mkdir -p "$root"',
    'test "$(stat -f %u "$root")" = "$(id -u)"',
    'chmod 700 "$root"',
    'profile="$root/profile"',
    'test ! -L "$profile"',
    'if test -e "$profile"; then test -d "$profile"; test "$(stat -f %u "$profile")" = "$(id -u)"; else mkdir -m 700 "$profile"; fi',
    'chmod 700 "$profile"',
    'archive="$root/incoming.zip"',
    'test ! -L "$archive"',
    'test "$(shasum -a 256 "$archive" | cut -d " " -f 1)" = ' + shellQuote(archiveSha256),
    'stage="$(mktemp -d "$root/install.XXXXXX")"',
    'complete=0',
    'app_replaced=0; previous_stopped=0',
    'finish_install() {',
    '  result=$?; trap - EXIT; set +e',
    '  if test "$complete" = 0; then',
    '    if test "$app_replaced" = 1; then',
    ...(verifyPrevious?[
      '      if launchctl print "gui/$uid/'+label+'" >/dev/null 2>&1; then launchctl bootout "gui/$uid/'+label+'" || exit 1; fi',
      '      /usr/bin/python3 -I -c '+shellQuote(waitForPrevious)+' "$installed" || exit 1',
      '      if launchctl print "gui/$uid/'+label+'" >/dev/null 2>&1; then exit 1; fi',
    ]:['      launchctl bootout "gui/$uid/' + label + '" >/dev/null 2>&1']),
    '      rm -rf "$installed" || exit 1',
    '      if test -d "$stage/previous.app"; then mv "$stage/previous.app" "$installed" || exit 1; fi',
    '      if test -f "$stage/previous.plist"; then cp -p "$stage/previous.plist" "$plist" || exit 1; else rm -f "$plist" || exit 1; fi',
    '    fi',
    '    if test "$previous_stopped" = 1; then '+(verifyPrevious?verifyPrevious+' || exit 1; ':'')+'launchctl bootstrap "gui/$uid" "$plist" || exit 1; fi',
    '  fi',
    '  rm -rf "$stage" || exit 1; rm -f "$archive" || exit 1',
    '  exit "$result"',
    '}',
    'trap finish_install EXIT',
    '/usr/bin/ditto -x -k "$archive" "$stage"',
    'test ! -e "$stage/previous.app"; test ! -L "$stage/previous.app"',
    'test ! -e "$stage/previous.plist"; test ! -L "$stage/previous.plist"',
    'bundle="$stage/Aglit AI.app"',
    '/usr/bin/codesign --verify --deep --strict -R ' + shellQuote('=anchor apple generic and certificate leaf[subject.OU] = "' + teamId + '"') + ' "$bundle"',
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
    'installed="$root/Aglit AI.app"',
    'plist="$root/runtime.plist"',
    'test ! -L "$installed"; test ! -L "$plist"',
    'uid="$(id -u)"',
    'if test -e "$plist"; then cp -p "$plist" "$stage/previous.plist"; fi',
    ...(verifyPrevious ? [
      verifyPrevious,
      'previous_loaded=0',
      'if launchctl print "gui/$uid/' + label + '" >/dev/null 2>&1; then',
      '  previous_loaded=1',
      '  launchctl bootout "gui/$uid/' + label + '"',
      'fi',
      '/usr/bin/python3 -I -c '+shellQuote(waitForPrevious)+' "$installed"',
      'if launchctl print "gui/$uid/'+label+'" >/dev/null 2>&1; then exit 1; fi',
      'previous_stopped="$previous_loaded"',
      // Stop cannot authorize a changed bundle or launch definition. Verify the
      // exact predecessor again immediately before moving the original app.
      verifyPrevious,
    ] : [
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
    ]),
    'if test -e "$installed"; then mv "$installed" "$stage/previous.app"; fi',
    'app_replaced=1',
    'mv "$bundle" "$installed"',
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
    'launchctl bootstrap "gui/$uid" "$plist"',
    'launchctl print "gui/$uid/' + label + '" >/dev/null',
    'complete=1',
  ].join('\n');
}

/** Reconnect verifies the exact admitted payload without another guest archive
 * or app copy. Version/build-info claims alone never admit an installed app. */
export function customerGuestExistingAppCommand(vmId:string,teamId:string,identity:Readonly<CustomerGuestArchiveIdentity>,apiPort=49117,nativeBaseline?:CustomerGuestBaseline):string {
  return customerGuestExistingAppProgram(vmId,teamId,identity,apiPort,nativeBaseline&&admittedCustomerGuestBaseline(nativeBaseline),true);
}
/** Already admitted target or structurally parsed native development predecessor.
 * The read-only predecessor variant never starts or replaces a runtime. */
function customerGuestExistingAppProgram(vmId:string,teamId:string,identity:Readonly<CustomerGuestArchiveIdentity>,apiPort:number,baseline:CustomerGuestBaseline|undefined,startRuntime:boolean):string {
  if(!name.test(vmId)||!/^[A-Z0-9]{10}$/.test(teamId)||
    !/^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,127}$/.test(identity.executable)||identity.executable.includes('..')||
    ![identity.executableSha256,identity.asarSha256,identity.resourcesSha256].every(value=>/^[a-f0-9]{64}$/.test(value))||
    !Number.isInteger(apiPort)||apiPort<1||apiPort>65535)throw Error('Invalid guest reconnect attestation');
  const label='ai.aglit.customer-guest.'+vmId;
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
    ...(startRuntime ? [
      'uid="$(id -u)"',
      'if ! launchctl print "gui/$uid/'+label+'" >/dev/null 2>&1; then launchctl bootstrap "gui/$uid" "$plist"; fi',
      'launchctl print "gui/$uid/'+label+'" >/dev/null',
    ] : []),
  ].join('\n');
}

export async function installCustomerGuestApp(
  vmId: string,
  appArchive: CustomerGuestArtifact,
  teamId: string,
  sshArgs: readonly string[],
  destination: string,
  assertLive: () => Promise<void>,
  signal: AbortSignal,
  apiPort = 49117,
  previousDevelopmentArtifacts?: readonly CustomerGuestArtifact[]
): Promise<void> {
  // Destination and SSH args are built by the controller from enrolled settings, not shell payloads.
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}@(10\.|192\.168\.)[0-9.]+$/.test(destination))
    throw new Error('Customer guest requires enrolled private SSH transport');
  if(previousDevelopmentArtifacts!==undefined&&(!Array.isArray(previousDevelopmentArtifacts)||previousDevelopmentArtifacts.length>16))
    throw Error('Bounded native development predecessor artifacts required');
  let command = customerGuestInstallCommand(vmId, teamId, appArchive.sha256, apiPort, appArchive.nativeBaseline);
  await assertLive();
  const identity=await customerGuestArchiveIdentity(appArchive.file,appArchive.sha256);
  try {
    await runCustomerGuestCommand('ssh',[...sshArgs,destination,customerGuestExistingAppCommand(vmId,teamId,identity,apiPort,appArchive.nativeBaseline)],assertLive,signal,120000,'install');
    return;
  } catch(error) {
    // Absence alone admits fresh installation. A changed signed development
    // payload needs an exact native predecessor capability; public mismatches
    // and unknown installations never fall back to a fresh install.
    const status=error instanceof Error?Object.getOwnPropertyDescriptor(error,'guestCommandFailure')?.value?.status:undefined;
    if(status!==75){
      if(status!==1||!previousDevelopmentArtifacts?.length)throw error;
      const target=appArchive.nativeBaseline&&admittedCustomerGuestBaseline(appArchive.nativeBaseline);
      if(!target||target.kind!=='aglit-local-development-guest-baseline-v1')throw error;
      let selected:PreviousDevelopmentInstall|undefined;
      for(const artifact of previousDevelopmentArtifacts){
        await assertLive();signal.throwIfAborted();
        const baseline=parseCustomerDevelopmentGuestBaseline(artifact.nativeBaseline);
        if(baseline.developmentProfileId!==target.developmentProfileId||baseline.publisherTeamId!==teamId||baseline.sha256!==artifact.sha256)
          throw Error('Original development guest predecessor required');
        const oldIdentity=await customerGuestArchiveIdentity(artifact.file,artifact.sha256);
        if(oldIdentity.archiveBytes!==baseline.bytes)throw Error('Original development guest archive differs');
        await assertLive();signal.throwIfAborted();
        try{
          await runCustomerGuestCommand('ssh',[...sshArgs,destination,customerGuestExistingAppProgram(vmId,teamId,oldIdentity,apiPort,baseline,false)],assertLive,signal,120000,'install');
          selected={baseline,identity:oldIdentity};break;
        }catch(previousError){
          if(!(previousError instanceof Error)||Object.getOwnPropertyDescriptor(previousError,'guestCommandFailure')?.value?.status!==1)throw previousError;
        }
      }
      if(!selected)throw error;
      command=customerGuestInstallProgram(vmId,teamId,appArchive.sha256,apiPort,appArchive.nativeBaseline,selected);
    }
  }
  await runCustomerGuestCommand('ssh', [...sshArgs, destination, customerMacGuestAwakeCommand], assertLive, signal, 120000, 'keepawake');
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'aglit-customer-app-'));
  try {
    const archive = await stageCustomerGuestArtifact(appArchive, directory, 'app.zip');
    await runCustomerGuestCommand('ssh', [...sshArgs, destination,
      'set -eu; umask 077; root="$HOME/Library/Application Support/Aglit Customer Guest"; test ! -L "$root"; mkdir -p "$root"; test "$(stat -f %u "$root")" = "$(id -u)"; chmod 700 "$root"; test ! -e "$root/incoming.zip"; test ! -L "$root/incoming.zip"; '+
      '/usr/bin/python3 -c '+shellQuote('import os,sys; s=os.statvfs(sys.argv[1]); sys.exit(0 if s.f_bavail*s.f_frsize >= int(sys.argv[2]) else 73)')+' "$root" '+shellQuote(String(identity.archiveBytes+identity.expandedBytes+256*1024**2))],
      assertLive, signal, 120000, 'prepare-install');
    // Stream the archive via SSH to a fixed path; no remote scp path interpretation.
    await assertLive();
    if (signal.aborted) throw new Error('Customer guest activation revoked');
    await new Promise<void>((resolve, reject) => {
      const child = spawn('ssh', [...sshArgs, destination,
        'set -C; umask 077; cat > "$HOME/Library/Application Support/Aglit Customer Guest/incoming.zip"'],
        { stdio: ['pipe', 'ignore', 'ignore'], signal });
      const timer = setTimeout(() => child.kill('SIGKILL'), 120000);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error('Guest app transfer failed')); });
      void pipeline(fs.createReadStream(archive), child.stdin!).catch(error => { child.kill(); reject(error); });
    });
    await runCustomerGuestCommand('ssh', [...sshArgs, destination, command], assertLive, signal, 120000, 'install');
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
