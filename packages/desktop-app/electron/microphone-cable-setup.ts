import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/** Installs the virtual microphone device that carries a stream viewer's voice
 * to apps on this computer: Aglit Microphone on Mac (our bundled CoreAudio
 * driver) and VB-CABLE on Windows (the vendor's official pack, fetched on
 * demand). Both need an administrator on this computer to approve the system
 * prompt. Never changes default audio devices.
 */
export type MicrophoneCableSetupResult = {
  success: boolean;
  device?: 'Aglit Microphone' | 'VB-CABLE';
  /** The driver is installed but the device may only appear after a restart. */
  restartRequired?: boolean;
  error?: string;
};

const run = promisify(execFile);

const MAC_HAL = '/Library/Audio/Plug-Ins/HAL';
const MAC_DRIVER = 'AglitAudio.driver';
const MAC_DEVICE = 'Aglit Microphone';
const MAC_REQUIREMENT =
  '=identifier "ai.aglit.audio" and anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8"';

// Official pack from https://vb-audio.com/Cable/ (donationware, www.vb-cable.com).
// Fetched from the vendor, never bundled or modified.
const VB_CABLE = Object.freeze({
  url: 'https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack46.zip',
  sha256: 'bc44e8974191a5a2427d6c979e2dab08dbb09925f3f435dfa2f0ba3e45b6eb90',
  maxBytes: 8 * 1024 * 1024,
  setup: 'VBCABLE_Setup_x64.exe',
  signer: 'BUREL VINCENT',
});

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

async function macDeviceVisible(): Promise<boolean> {
  try {
    const { stdout } = await run('/usr/sbin/system_profiler', ['SPAudioDataType', '-json', '-timeout', '10'],
      { encoding: 'utf8', timeout: 20_000, maxBuffer: 4 * 1024 * 1024 });
    return stdout.includes(`"${MAC_DEVICE}"`);
  } catch { return false; }
}

function findBundledMacDriver(helperPath: string | undefined): string | null {
  if (!helperPath) return null;
  let directory = path.dirname(helperPath);
  for (let depth = 0; depth < 6; depth++) {
    const candidate = path.join(directory, 'audio', MAC_DRIVER);
    if (fs.existsSync(path.join(candidate, 'Contents', 'MacOS', 'AglitAudio'))) return candidate;
    directory = path.dirname(directory);
  }
  return null;
}

async function setupMac(deps: { packaged: boolean; helperPath?: string }): Promise<MicrophoneCableSetupResult> {
  if (await macDeviceVisible()) return { success: true, device: 'Aglit Microphone' };
  const source = findBundledMacDriver(deps.helperPath);
  if (!source || source.includes("'")) {
    return { success: false, error:
      'This Aglit build does not include the Aglit Microphone device. Update Aglit on the remote computer, then share your microphone again.' };
  }
  // Packaged builds only install our Developer ID-signed driver. The copy is
  // verified again as root, after it has left the user-writable location.
  const verify = deps.packaged;
  if (verify) await run('/usr/bin/codesign', ['--verify', '--strict', '-R', MAC_REQUIREMENT, source], { timeout: 30_000 });
  const script = [
    'set -eu',
    'PATH=/usr/bin:/bin:/usr/sbin:/sbin; export PATH',
    `hal='${MAC_HAL}'`,
    `staged="$hal/.${MAC_DRIVER}.new"`,
    '/bin/mkdir -p "$hal"',
    '/bin/rm -rf "$staged"',
    `/usr/bin/ditto '${source}' "$staged"`,
    '/usr/sbin/chown -R root:wheel "$staged"',
    '/bin/chmod -R go-w "$staged"',
    ...(verify ? [`/usr/bin/codesign --verify --strict -R '${MAC_REQUIREMENT}' "$staged"`] : []),
    `/bin/rm -rf "$hal/${MAC_DRIVER}"`,
    `/bin/mv "$staged" "$hal/${MAC_DRIVER}"`,
    // CoreAudio only loads a new device when its server restarts. Sound on this
    // computer pauses for a moment; default devices are left as they are.
    '/usr/bin/killall coreaudiod || true',
  ].join('; ');
  const quoted = script.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  try {
    await run('/usr/bin/osascript', ['-e',
      `do shell script "${quoted}" with prompt "Aglit wants to add the Aglit Microphone device, so apps on this computer can hear the person viewing it." with administrator privileges`],
      { timeout: 5 * 60_000 });
  } catch (error) {
    const cancelled = /-128|User canceled/i.test(String((error as { stderr?: string }).stderr ?? error));
    return { success: false, error: cancelled
      ? 'Microphone setup was cancelled on the remote computer. Share your microphone again to retry.'
      : 'Aglit Microphone could not be installed on the remote computer. An administrator must approve the prompt there.' };
  }
  for (let attempt = 0; attempt < 15; attempt++) {
    if (await macDeviceVisible()) return { success: true, device: 'Aglit Microphone' };
    await sleep(1000);
  }
  return { success: true, device: 'Aglit Microphone', restartRequired: true };
}

async function setupWindows(): Promise<MicrophoneCableSetupResult> {
  if (process.arch !== 'x64') {
    return { success: false, error: 'Microphone setup is not available for this Windows computer yet.' };
  }
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'aglit-vbcable-'));
  try {
    const response = await fetch(VB_CABLE.url, { redirect: 'error', signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw Error('download');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > VB_CABLE.maxBytes ||
        createHash('sha256').update(bytes).digest('hex') !== VB_CABLE.sha256) throw Error('checksum');
    const archive = path.join(directory, 'vbcable.zip');
    await fs.promises.writeFile(archive, bytes, { flag: 'wx' });
    await run(path.join(systemRoot, 'System32', 'tar.exe'), ['-xf', archive, '-C', directory],
      { timeout: 60_000, windowsHide: true });
    const setup = path.join(directory, VB_CABLE.setup);
    // The pinned checksum already identifies the pack; the vendor signature is
    // checked as well before anything runs elevated. `-i -h` installs silently.
    const command = [
      "$ErrorActionPreference = 'Stop'",
      '$signature = Get-AuthenticodeSignature -LiteralPath $env:AGLIT_VBCABLE_SETUP',
      `if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '${VB_CABLE.signer}') { exit 3 }`,
      "$process = Start-Process -FilePath $env:AGLIT_VBCABLE_SETUP -ArgumentList '-i','-h' -Verb RunAs -Wait -PassThru",
      'exit $process.ExitCode',
    ].join('; ');
    await run(path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
      { timeout: 5 * 60_000, windowsHide: true, env: { ...process.env, AGLIT_VBCABLE_SETUP: setup } });
    // The vendor asks for a restart to finish; the device usually appears at once.
    return { success: true, device: 'VB-CABLE', restartRequired: true };
  } catch (error) {
    const reason = error instanceof Error ? error.message : '';
    return { success: false, error: reason === 'download' || reason === 'checksum'
      ? 'The VB-CABLE microphone device could not be downloaded on the remote computer. Check its connection, then share your microphone again.'
      : 'The VB-CABLE microphone device could not be installed on the remote computer. An administrator must approve the Windows prompt there.' };
  } finally {
    await fs.promises.rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

let pending: Promise<MicrophoneCableSetupResult> | undefined;
let lastFailure: { at: number; result: MicrophoneCableSetupResult } | undefined;

/** One setup at a time. A declined or failed attempt is not prompted again for
 * ten minutes, so stream reconnects cannot stack administrator prompts.
 */
export function setupMicrophoneCable(deps: { packaged: boolean; helperPath?: () => string }): Promise<MicrophoneCableSetupResult> {
  if (pending) return pending;
  if (lastFailure && Date.now() - lastFailure.at < 10 * 60_000) return Promise.resolve(lastFailure.result);
  const attempt = (async (): Promise<MicrophoneCableSetupResult> => {
    if (process.platform === 'darwin') {
      let helperPath: string | undefined;
      try { helperPath = deps.helperPath?.(); } catch { helperPath = undefined; }
      return setupMac({ packaged: deps.packaged, helperPath });
    }
    if (process.platform === 'win32') return setupWindows();
    return { success: false, error: 'Microphone forwarding is not available on this remote computer.' };
  })().catch((): MicrophoneCableSetupResult => ({ success: false,
    error: 'Microphone setup failed on the remote computer. Share your microphone again to retry.' }));
  pending = attempt;
  void attempt.then(result => {
    lastFailure = result.success ? undefined : { at: Date.now(), result };
    pending = undefined;
  });
  return attempt;
}
