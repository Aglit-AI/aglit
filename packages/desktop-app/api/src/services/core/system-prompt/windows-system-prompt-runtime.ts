import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { windowsSystemPromptNativeIdentity } from '../../../generated/windows-system-prompt-native-identity';
import { windowsSystemPromptInstallPrelude } from '../../../../../../host-setup-shared/src/contracts/windows-system-prompt-install';

type Request = { operation: 'inspect' } | { operation: 'respond'; expected: string; response: 'allow_once' | 'deny' };
type Resource = { kind: string; version: number; sourceSha256: string; sha256: string };
type Context = { profile: string; resources: string; resource: Resource };
let context: Context | undefined;
let initialization: Promise<{ state: 'ready' | 'unavailable' | 'not_applicable' }> | undefined;

const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
function read(file: string, maximum: number): Buffer {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size < 1 || stat.size > maximum ||
      fs.realpathSync.native(file).toLowerCase() !== path.resolve(file).toLowerCase()) throw Error('Canonical native resource required.');
  return fs.readFileSync(file);
}
function native(executable: string, args: string[], input: unknown, signal?: AbortSignal, timeout = 22000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    for (const name of Object.keys(env)) if (name.toLowerCase() === 'psmodulepath') delete env[name];
    const child = execFile(executable, args, { env, signal, timeout, maxBuffer: 60000, windowsHide: true }, (error, stdout) => {
      if (error) { reject(Error('Installed system-prompt helper unavailable.')); return; }
      try { resolve(JSON.parse(String(stdout))); } catch { reject(Error('Native receipt required.')); }
    });
    child.stdin?.on('error', () => {}); child.stdin?.end(JSON.stringify(input));
  });
}
function installed(value: Context, currentSource = true): string {
  // The key is consumed only by the installed native client, never logged or
  // accepted from a tool call. The client independently checks private custody,
  // enrollment, protected image bytes and the SYSTEM-owned pipe endpoint.
  const receipt = JSON.parse(read(path.join(value.profile, 'system-prompt-runtime-v1.json'), 16384).toString('utf8'));
  if (Object.keys(receipt).sort().join(',') !== 'executable,hardware,id,key,kind,ownerSha256,profile,sha256,sid,sourceSha256,version' ||
      receipt.kind !== 'aglit-windows-system-prompt-runtime-v1' || receipt.version !== 1 ||
      typeof receipt.profile !== 'string' || receipt.profile.toLowerCase() !== value.profile.toLowerCase() ||
      typeof receipt.sourceSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.sourceSha256) ||
      (currentSource && receipt.sourceSha256 !== value.resource.sourceSha256) ||
      (currentSource && receipt.sha256 !== value.resource.sha256) ||
      typeof receipt.key !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.key) ||
      typeof receipt.ownerSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.ownerSha256) ||
      typeof receipt.sid !== 'string' || receipt.sid.length > 190 || typeof receipt.hardware !== 'string' ||
      typeof receipt.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.sha256) || typeof receipt.executable !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(receipt.id) ||
      path.resolve(receipt.executable).toLowerCase() !== path.join(process.env.ProgramData ?? 'C:\\ProgramData',
        `AglitSystemPromptRuntime-${receipt.id}`, 'PromptBroker.exe').toLowerCase() ||
      hash(read(receipt.executable, 1024 * 1024)) !== receipt.sha256) throw Error('Admitted installed helper required.');
  return receipt.executable;
}
async function healthy(value: Context): Promise<boolean> {
  try {
    const receipt: any = await native(installed(value), ['--runtime-client', value.profile], { operation: 'health' });
    return receipt && Object.keys(receipt).sort().join(',') === 'sourceSha256,status,version' &&
      receipt.status === 'ready' && receipt.version === 1 && receipt.sourceSha256 === value.resource.sourceSha256;
  } catch { return false; }
}

/** Desktop-owned startup/migration, not a tool input or an environment grant.
 * Guest provisioning may already be elevated. Physical installations and
 * older guests retain their one initial native administrator setup approval. */
export function initializeWindowsSystemPromptRuntime(profile: string, resources: string) {
  if (initialization) return initialization;
  initialization = (async (): Promise<{ state: 'ready' | 'unavailable' | 'not_applicable' }> => {
    if (process.platform !== 'win32') return { state: 'not_applicable' };
    const expected = path.join(os.homedir(), 'AppData', 'Local', 'Aglit Customer Guest', 'profile');
    const guest = path.resolve(profile).toLowerCase() === expected.toLowerCase() &&
      fs.existsSync(path.join(profile, 'native-local-owner.json'));
    try {
      let development = false;
      if (!guest) {
        const file = path.join(path.dirname(profile), 'installation.json');
        if (!fs.existsSync(file)) return { state: 'not_applicable' };
        const installation = JSON.parse(read(file, 65536).toString('utf8'));
        development = installation.kind === 'aglit-computer-use-development-v1';
        if ((!development && installation.kind !== 'aglit-computer-use-installation-v1') ||
            installation.miniComputerOwnerSha256 !== undefined ||
            typeof installation.root !== 'string' || typeof installation.profile !== 'string' ||
            typeof installation.executable !== 'string' ||
            path.resolve(installation.root).toLowerCase() !== path.dirname(path.resolve(profile)).toLowerCase() ||
            path.resolve(installation.profile).toLowerCase() !== path.resolve(profile).toLowerCase() ||
            fs.realpathSync.native(installation.executable).toLowerCase() !== fs.realpathSync.native(process.execPath).toLowerCase())
          return { state: 'not_applicable' };
      }
      const admitted = windowsSystemPromptNativeIdentity as Resource | null;
      if (!admitted) return { state: 'unavailable' };
      const packaged = path.join(resources, 'windows-system-prompt');
      // Source profiles use only the compiler's immutable, hash-bound output.
      // Selecting a path is not admission; the descriptor and image must match.
      const root = development && !fs.existsSync(path.join(packaged, 'resource.json'))
        ? path.join(os.homedir(), '.aglit-ai/pipelines/windows-system-prompt-broker', admitted.sourceSha256.slice(0, 16))
        : packaged;
      const resource = JSON.parse(read(path.join(root, 'resource.json'), 4096).toString('utf8')) as Resource;
      if (Object.keys(resource).sort().join(',') !== 'kind,sha256,sourceSha256,version' ||
          resource.kind !== 'aglit-windows-system-prompt-resource-v1' || resource.version !== 1 ||
          !admitted || admitted.sourceSha256 !== resource.sourceSha256 || admitted.sha256 !== resource.sha256 ||
          !/^[a-f0-9]{64}$/.test(resource.sha256) || !/^[a-f0-9]{64}$/.test(resource.sourceSha256)) throw Error();
      const executable = path.join(root, 'PromptBroker.exe');
      if (hash(read(executable, 1024 * 1024)) !== resource.sha256) throw Error();
      const value = { profile, resources, resource }; context = value;
      if (await healthy(value)) return { state: 'ready' };
      if (fs.existsSync(path.join(profile, 'system-prompt-runtime-v1.json'))) {
        try { installed(value, false); } catch { return { state: 'unavailable' }; }
        try { installed(value); return { state: 'unavailable' }; }
        catch { /* A different admitted native source needs its versioned migration. */ }
      }
      const program = String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;
${windowsSystemPromptInstallPrelude}
try{$code=Invoke-AglitPromptRuntimeInstall -Executable $r.executable -Profile $r.profile -Sha256 $r.sha256;if($code -ne 0){exit $code};[Console]::Write('{"installed":true}')}catch{exit 1}`;
      await native('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(program, 'utf16le').toString('base64')],
        { executable, profile, sha256: resource.sha256 }, undefined, 120000);
      return { state: await healthy(value) ? 'ready' : 'unavailable' };
    } catch { return { state: 'unavailable' }; }
  })();
  return initialization;
}

export async function requestInstalledWindowsSystemPrompt(request: Request, signal?: AbortSignal): Promise<unknown> {
  if (!initialization) return undefined;
  await initialization; signal?.throwIfAborted();
  if (!context || !fs.existsSync(path.join(context.profile, 'system-prompt-runtime-v1.json'))) return undefined;
  try { return await native(installed(context), ['--runtime-client', context.profile], request, signal); }
  catch { return { status: 'unavailable', reason: 'native_helper_unavailable' }; }
}
