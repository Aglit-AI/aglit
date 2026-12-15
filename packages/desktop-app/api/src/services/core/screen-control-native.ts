import { execFile, execFileSync } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';

const runCodeSign = promisify(execFile);
const codeSignTimeoutMs = 15_000;

/** Every macOS capture/input/MCP entrypoint admits the same sealed app identity.
 * An override is a location hint, never permission to run a modified executable. */
function* screenControlChecks(candidate: string): Generator<string[], string, void> {
  let environment = process.env.AGLIT_DESKTOP_ENVIRONMENT;
  if (environment === undefined && process.versions.electron && process.defaultApp &&
      process.env.NODE_ENV === 'development' && process.env.AGLIT_DEV_COMPUTER_USE_ROOT) {
    const development = require('../../../../shared/computer-use-development.cjs').readComputerUseDevelopment();
    const executable = fs.realpathSync(process.execPath);
    if (!development || development.executable !== executable ||
        development.sha256 !== createHash('sha256').update(fs.readFileSync(executable)).digest('hex')) {
      throw Error('Original signed source Dev executable receipt required.');
    }
    yield ['--verify', '--strict', '--all-architectures', '-R',
      '=identifier "ai.aglit.desktop.dev" and anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8"',
      path.resolve(executable, '../../..')];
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
      yield ['--verify', '--strict', '-R',
        '=identifier "ai.aglit.desktop" and anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8"',
        hostBundle];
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
  yield ['--verify', '--strict', '--all-architectures', '-R',
    '=identifier "' + identity.appId + '" and anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8"',
    bundle];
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

export function verifyScreenControlExecutable(candidate: string): string {
  let key: string | null = null;
  try {
    key = screenControlVerificationKey(candidate);
    const verified = verifiedScreenControl.get(key);
    if (verified && Date.now() - verified.at < VERIFIED_SCREEN_CONTROL_TTL_MS) return verified.executable;
  } catch {
    key = null;
  }
  const checks = screenControlChecks(candidate);
  let step = checks.next();
  while (!step.done) {
    execFileSync('/usr/bin/codesign', step.value, { stdio: 'pipe', timeout: codeSignTimeoutMs });
    step = checks.next();
  }
  return rememberVerification(key, step.value);
}

function rememberVerification(key: string | null, executable: string): string {
  if (key && process.versions.electron) {
    if (verifiedScreenControl.size > 8) verifiedScreenControl.clear();
    verifiedScreenControl.set(key, { executable, at: Date.now() });
  }
  return executable;
}

// A thumbnail request must leave the Desktop event loop free to serve health probes.
// Use the same ordered checks as synchronous callers and reject any identity change
// while codesign was running before allowing the helper to start.
export async function verifyScreenControlExecutableAsync(candidate: string): Promise<string> {
  const key = screenControlVerificationKey(candidate);
  const verified = verifiedScreenControl.get(key);
  if (verified && Date.now() - verified.at < VERIFIED_SCREEN_CONTROL_TTL_MS) return verified.executable;
  const checks = screenControlChecks(candidate);
  let step = checks.next();
  while (!step.done) {
    await runCodeSign('/usr/bin/codesign', step.value, { timeout: codeSignTimeoutMs });
    if (screenControlVerificationKey(candidate) !== key) {
      throw Error('Screen Control identity changed during verification.');
    }
    step = checks.next();
  }
  return rememberVerification(key, step.value);
}
