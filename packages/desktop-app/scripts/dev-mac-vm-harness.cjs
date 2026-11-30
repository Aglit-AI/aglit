'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const installedHarness = path.join(os.homedir(), 'Applications', 'Aglit Desktop VM Dev.app');
const stagingBundles = [
  path.join(os.homedir(), 'Applications', 'Aglit (Staging).app'),
  '/Applications/Aglit (Staging).app',
];
const requirement = '=anchor apple generic and identifier "ai.aglit.desktop" and certificate leaf[subject.OU] = "JXF6MR68Q8" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists';
const errorMessage = 'Mac Desktop VM Dev needs a compatible signed Desktop VM development .app. Run `pnpm -C packages/desktop-app run dev:install-vm-harness /absolute/path/to/desktop-vm.app` using a signed Pipeline artifact with local-source support. Set AGLIT_DEV_VM_HARNESS=0 for non-VM work.';

function inspectHarness(bundlePath) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || !path.isAbsolute(bundlePath)) {
    throw new Error(errorMessage);
  }
  try {
    const bundle = fs.realpathSync(bundlePath);
    const contents = path.join(bundle, 'Contents');
    const resources = path.join(contents, 'Resources');
    const options = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 };
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R', requirement, bundle], options);
    const name = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print CFBundleExecutable', path.join(contents, 'Info.plist')], options).trim();
    if (!name || name !== path.basename(name)) throw new Error('Invalid Desktop executable name');
    const executable = path.join(contents, 'MacOS', name);
    fs.accessSync(executable, fs.constants.X_OK);
    const descriptor = JSON.parse(fs.readFileSync(path.join(resources, 'store-vm-engine.json'), 'utf8'));
    if (descriptor.kind !== 'aglit-desktop-mac-engine-package-v1' ||
        descriptor.bundleIdentifier !== 'ai.aglit.desktop' || descriptor.teamIdentifier !== 'JXF6MR68Q8') {
      throw new Error('Missing Desktop VM engine');
    }
    const asar = require('@electron/asar');
    const archive = path.join(resources, 'app.asar');
    const metadata = JSON.parse(asar.extractFile(archive, 'package.json'));
    if (metadata.aglitDesktopVmDevHarness !== 1) throw new Error('Missing signed development harness opt-in');
    const frameworkInfo = path.join(contents, 'Frameworks', 'Electron Framework.framework', 'Resources', 'Info.plist');
    const version = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print CFBundleShortVersionString', frameworkInfo], options).trim();
    if (version !== require('electron/package.json').version) throw new Error('Desktop Electron version mismatch');
    return { bundle, executable };
  } catch (error) {
    throw new Error(errorMessage, { cause: error });
  }
}

function resolveDevMacVmHarness() {
  if (process.env.AGLIT_DEV_VM_HARNESS_APP) return inspectHarness(process.env.AGLIT_DEV_VM_HARNESS_APP);
  const compatible = [];
  for (const candidate of [installedHarness, ...stagingBundles]) {
    try {
      const harness = inspectHarness(candidate);
      const info = fs.statSync(path.join(harness.bundle, 'Contents', 'Info.plist'));
      compatible.push({ harness, modified: Math.floor(info.mtimeMs / 1000), cached: candidate === installedHarness });
    } catch {
      continue;
    }
  }
  const newest = compatible.sort((left, right) => right.modified - left.modified)[0];
  if (!newest) throw new Error(errorMessage);
  if (newest.cached) return newest.harness;
  installHarness(newest.harness.bundle);
  return inspectHarness(installedHarness);
}

function installHarness(bundlePath) {
  const { bundle } = inspectHarness(path.resolve(bundlePath));
  if (bundle === installedHarness) return;
  const destination = path.dirname(installedHarness);
  fs.mkdirSync(destination, { recursive: true });
  const temp = fs.mkdtempSync(path.join(destination, '.aglit-vm-dev-'));
  const staged = path.join(temp, 'staged.app');
  const previous = path.join(temp, 'previous.app');
  try {
    execFileSync('/usr/bin/ditto', [bundle, staged]);
    inspectHarness(staged);
    try {
      fs.renameSync(installedHarness, previous);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    try {
      fs.renameSync(staged, installedHarness);
    } catch (error) {
      if (fs.existsSync(previous)) fs.renameSync(previous, installedHarness);
      throw error;
    }
  } finally {
    if (fs.existsSync(installedHarness) || !fs.existsSync(previous)) {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }
}

if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw new Error(errorMessage);
    installHarness(process.argv[2]);
    console.log(`[dev] Installed signed Desktop VM harness at ${installedHarness}`);
  } catch (error) {
    console.error(`[dev] ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { resolveDevMacVmHarness };
