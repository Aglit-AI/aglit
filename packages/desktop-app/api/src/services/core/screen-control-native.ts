import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';

const runCodeSign = promisify(execFile);
const codeSignTimeoutMs = 15_000;

/** Every macOS capture/input/MCP entrypoint admits the same sealed app identity.
 * An override is a location hint, never permission to run a modified executable. */
async function verifyUncached(candidate: string, key: string): Promise<string> {
  const verify = async (args: string[]) => {
    await runCodeSign('/usr/bin/codesign', args, { timeout: codeSignTimeoutMs });
    if (screenControlVerificationKey(candidate) !== key) {
      throw Error('Screen Control identity changed during verification.');
    }
  };
  let environment = process.env.AGLIT_DESKTOP_ENVIRONMENT;
  if (environment === undefined && process.versions.electron && process.defaultApp &&
      process.env.NODE_ENV === 'development' && process.env.AGLIT_DEV_COMPUTER_USE_ROOT) {
    const development = require('../../../../shared/computer-use-development.cjs').readComputerUseDevelopment();
    const executable = fs.realpathSync(process.execPath);
    if (!development || development.executable !== executable ||
        development.sha256 !== createHash('sha256').update(fs.readFileSync(executable)).digest('hex')) {
      throw Error('Original signed source Dev executable receipt required.');
    }
    await verify(['--verify', '--strict', '--all-architectures', '-R',
      '=identifier "ai.aglit.desktop.dev" and anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8"',
      path.resolve(executable, '../../..')]);
    // Bind only this native operation; scoped Desktop bootstrap would change
    // the original source profile/ports. Never mutate its environment here.
    environment = 'dev';
  }
  if (environment === undefined && process.versions.electron && !process.defaultApp) {
    const electron = require('electron');
    const metadata = JSON.parse(fs.readFileSync(path.join(electron.app.getAppPath(), 'package.json'), 'utf8'));
    if (electron.app.isPackaged && metadata.name === '@aglit-ai/desktop-app' && !metadata.aglitDesktopEnvironment) {
      // The production bootstrap deliberately has no scoped descriptor. Bind it
      // only after validating the executing production package's native identity.
      const hostBundle = path.resolve(process.execPath, '../../..');
      await verify(['--verify', '--strict', '-R',
        '=identifier "ai.aglit.desktop" and anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8"',
        hostBundle]);
      environment = 'production';
    }
  }
  const identity = require('../../../../shared/screen-control-identity.cjs')
    .descriptor(environment);
  const executable = fs.realpathSync(candidate);
  const bundle = path.resolve(executable, '../../..');
  if (!bundle.endsWith('.app') ||
      path.relative(bundle, executable) !== 'Contents/MacOS/screen-capture-helper') {
    throw Error('Screen Control requires its signed app bundle.');
  }
  await verify(['--verify', '--strict', '--all-architectures', '-R',
    '=identifier "' + identity.appId + '" and anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8"',
    bundle]);
  return executable;
}

// Permission and status reads can require two codesign checks per request. Reuse a
// successful result only while every verified file is byte-for-byte the same
// file (device, inode, size, mtime, ctime) including both code signatures, the
// environment inputs and the Dev receipt are unchanged, and the result is
// recent. Any difference, missing file or error re-runs the full check.
const VERIFIED_SCREEN_CONTROL_TTL_MS = 10 * 60_000;
const verifiedScreenControl = new Map<string, { executable: string; at: number }>();

function fileIdentity(file: string): string {
  const stat = fs.statSync(file);
  return [file, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
}

function screenControlVerificationKey(candidate: string): string {
  const executable = fs.realpathSync(candidate);
  const bundle = path.resolve(executable, '../../..');
  const host = fs.realpathSync(process.execPath);
  const hostBundle = path.resolve(host, '../../..');
  const development = process.env.AGLIT_DEV_COMPUTER_USE_ROOT
    ? require('../../../../shared/computer-use-development.cjs').readComputerUseDevelopment()
    : null;
  return [
    process.env.AGLIT_DESKTOP_ENVIRONMENT ?? '', process.env.NODE_ENV ?? '',
    process.env.AGLIT_DEV_COMPUTER_USE_ROOT ?? '', String(Boolean(process.defaultApp)),
    development?.executable ?? '', development?.sha256 ?? '',
    fileIdentity(executable), fileIdentity(path.join(bundle, 'Contents/_CodeSignature/CodeResources')),
    fileIdentity(host),
    // A standalone Node host has no app bundle. Its explicit environment still
    // requires the same signed helper, including the helper's CodeResources.
    process.versions.electron
      ? fileIdentity(path.join(hostBundle, 'Contents/_CodeSignature/CodeResources'))
      : 'standalone-node',
  ].join('|');
}

// Permission polls, thumbnails, input and video can all start on the same tick.
// Share only identical checks and release every waiter on failure or timeout.
const pendingVerifications = new Map<string, Promise<string>>();

export async function verifyScreenControlExecutable(candidate: string): Promise<string> {
  const key = screenControlVerificationKey(candidate);
  const verified = verifiedScreenControl.get(key);
  if (verified && Date.now() - verified.at < VERIFIED_SCREEN_CONTROL_TTL_MS) return verified.executable;
  const pending = pendingVerifications.get(key);
  if (pending) return pending;

  const check = verifyUncached(candidate, key);
  pendingVerifications.set(key, check);
  try {
    const executable = await check;
    if (process.versions.electron) {
      if (verifiedScreenControl.size > 8) verifiedScreenControl.clear();
      verifiedScreenControl.set(key, { executable, at: Date.now() });
    }
    return executable;
  } finally {
    pendingVerifications.delete(key);
  }
}
