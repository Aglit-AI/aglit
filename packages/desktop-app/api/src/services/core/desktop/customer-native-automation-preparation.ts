import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createNativeCaptureConsentRuntime } from '../../../../../../host-setup-shared/src/contracts/native-capture-consent-source';
import { readCustomerGuestLocalOwner } from '../../user/customer-guest-local-owner';
import { admittedCustomerDevelopmentSource } from '../../../../../electron/customer-development-control';

let prepared: Promise<void> | undefined;
let closing = false;
let stopCommand: (() => void) | undefined;

export async function closeCustomerNativeAutomationPreparation(): Promise<void> {
  closing = true;
  stopCommand?.();
  await prepared?.catch(() => undefined);
}

/** First use in the original signed guest process only. VM resume keeps this
 * process and its completed preparation; no setup or account work is replayed. */
export async function prepareCustomerNativeAutomation(): Promise<void> {
  if (process.platform !== 'darwin' || process.env.AGLIT_LOCAL_GUEST !== '1') return;
  if (closing) throw new Error('Native automation preparation is closing');
  if (prepared) return prepared;
  const task = async () => {
    const owner = readCustomerGuestLocalOwner();
    // Managed guests can inherit LOCAL_GUEST without a customer enrollment.
    // They keep their existing automation path and receive no new capability.
    if (!owner) return;
    if (owner?.kind !== 'customer-local-guest-owner-v1')
      throw new Error('Original native automation owner required');
    const development = admittedCustomerDevelopmentSource();
    const executable = development
      ? path.join(development.workspace, 'packages/desktop-app/.cache/dev-electron-dist/Aglit AI (Dev).app/Contents/MacOS/Electron')
      : (() => {
        // A CLI-installed mini computer runs the installed runtime, not a packaged baseline.
        const root = path.join(os.homedir(), 'Library/Application Support/Aglit Customer Guest');
        const packaged = path.join(root, 'Aglit AI.app');
        if (fs.existsSync(packaged)) return path.join(packaged, 'Contents/MacOS/Aglit AI');
        // The CLI moves its runtime on every update; its private installation record names the
        // current executable, and assertCurrent below requires this process to be that one.
        const installation = path.join(root, 'cli-installation');
        const installed = JSON.parse(fs.readFileSync(path.join(installation, 'installation.json'), 'utf8'))?.executable;
        if (typeof installed !== 'string' || !installed.startsWith(installation + path.sep) ||
            !installed.endsWith('/Aglit AI.app/Contents/MacOS/Aglit AI'))
          throw new Error('Original native automation runtime required');
        return installed;
      })();
    const assertCurrent = () => {
      development?.assertCurrent();
      if (closing || fs.realpathSync(process.execPath) !== executable ||
          development && development.guestUid !== owner.guestUid ||
          JSON.stringify(readCustomerGuestLocalOwner()) !== JSON.stringify(owner))
        throw new Error('Original native automation process changed');
    };
    assertCurrent();
    const runtime = createNativeCaptureConsentRuntime();
    const watch = await runtime.acquire();
    try {
      if (!watch.ready) throw new Error('Native automation consent preparation unavailable');
      assertCurrent();
      // This read runs under Aglit's own responsibility. It requests only the
      // System Events access already used by saved-window focus and desktop UI.
      await new Promise<void>((resolve, reject) => {
        const child = spawn('/usr/bin/osascript', [], { stdio: ['pipe', 'pipe', 'pipe'] });
        let output = '', failed = false, closed = false;
        let killTimer: ReturnType<typeof setTimeout> | undefined;
        const stop = () => {
          failed = true;
          if (!closed) child.kill('SIGTERM');
          killTimer ??= setTimeout(() => { if (!closed) child.kill('SIGKILL'); }, 2000);
        };
        const timer = setTimeout(stop, 12000);
        stopCommand = stop;
        child.stdout.on('data', bytes => { output += bytes; if (output.length > 256) stop(); });
        child.stderr.on('data', () => { /* Native error text never leaves this preparation. */ });
        child.stdin.on('error', stop);
        child.once('error', () => { failed = true; });
        child.once('close', code => {
          closed = true; clearTimeout(timer); clearTimeout(killTimer);
          if (stopCommand === stop) stopCommand = undefined;
          if (!failed && code === 0 && output.trim() === 'System Events') resolve();
          else reject(new Error('Native System Events automation preparation failed'));
        });
        child.stdin.end('tell application id "com.apple.systemevents" to get name');
      });
      assertCurrent();
      const result = await watch.complete();
      if (result.status !== 'completed') throw new Error('Native automation consent did not settle');
      assertCurrent();
    } finally {
      await watch.stop();
    }
  };
  const promise = prepared = task();
  try { await promise; }
  catch (error) { if (prepared === promise) prepared = undefined; throw error; }
}
