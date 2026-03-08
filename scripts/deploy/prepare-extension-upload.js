#!/usr/bin/env node

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..', '..');
const CHROME_EXTENSION_STORE_UPLOAD_URL =
  'https://chrome.google.com/u/6/webstore/devconsole/7767c08c-ee13-44ac-b013-7a20d8f9511b/bbobmchijgohbkajmidhccpdgmdfinno/edit/package';

function resolveChromeExtensionSource() {
  const candidates = [
    path.join(root, 'packages', 'chrome-extension'),
    path.join(root, 'packages', 'desktop-app', 'chrome-extension'),
    path.join(root, 'chrome-extension'),
  ];

  for (const candidate of candidates) {
    const manifestPath = path.join(candidate, 'manifest.json');
    if (fs.existsSync(manifestPath)) {
      return candidate;
    }
  }
  return null;
}

function readExtensionVersion(extensionPath) {
  const manifestPath = path.join(extensionPath, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return null;
  }
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return typeof manifest.version === 'string' ? manifest.version : null;
  } catch {
    return null;
  }
}

function zipAvailable() {
  const probe = spawnSync('zip', ['-v'], { stdio: 'ignore' });
  return probe.status === 0;
}

function listManifestFiles(rootDir) {
  const matches = [];
  const stack = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(entryPath);
        continue;
      }
      if (entry.isFile() && entry.name === 'manifest.json') {
        matches.push(entryPath);
      }
    }
  }
  return matches;
}

function zipWithPowerShell(sourceDir, zipPath) {
  const escapedSource = sourceDir.replace(/'/g, "''");
  const escapedZip = zipPath.replace(/'/g, "''");
  const command = [
    'powershell',
    '-NoProfile',
    '-Command',
    `Compress-Archive -Path '${escapedSource}\\*' -DestinationPath '${escapedZip}' -Force`,
  ];
  const result = spawnSync(command[0], command.slice(1), { stdio: 'inherit', shell: true });
  return result.status === 0;
}

function main() {
  const extensionSource = resolveChromeExtensionSource();
  if (!extensionSource) {
    console.error('Chrome extension source not found.');
    process.exit(1);
  }

  const downloadsDir = path.join(os.homedir(), 'Downloads');
  if (!fs.existsSync(downloadsDir)) {
    console.error('Downloads folder not found.');
    process.exit(1);
  }

  const version = readExtensionVersion(extensionSource);
  const bundleNames = ['aglit-ai-chrome-extension', 'aglit-chrome-extension'];
  const targetDir = path.join(downloadsDir, bundleNames[0]);
  const zipPath = path.join(downloadsDir, `${bundleNames[0]}.zip`);

  for (const bundleName of bundleNames) {
    const bundleDir = path.join(downloadsDir, bundleName);
    fs.rmSync(bundleDir, { recursive: true, force: true });
    fs.mkdirSync(bundleDir, { recursive: true });
    fs.cpSync(extensionSource, bundleDir, { recursive: true });
  }

  const rootManifest = path.join(targetDir, 'manifest.json');
  const manifests = listManifestFiles(targetDir);
  if (!fs.existsSync(rootManifest)) {
    console.error('Extension manifest.json missing in staging directory.');
    process.exit(1);
  }
  if (manifests.length !== 1 || manifests[0] !== rootManifest) {
    console.error('Multiple manifest.json files found in extension bundle:');
    manifests.forEach(filePath => console.error(` - ${filePath}`));
    process.exit(1);
  }

  if (fs.existsSync(zipPath)) {
    fs.rmSync(zipPath, { force: true });
  }

  let zipCreated = false;
  if (process.platform === 'win32') {
    zipCreated = zipWithPowerShell(targetDir, zipPath);
  } else if (zipAvailable()) {
    const zipResult = spawnSync('zip', ['-r', zipPath, '.'], {
      cwd: targetDir,
      stdio: 'inherit',
    });
    zipCreated = zipResult.status === 0;
  }

  console.log('Chrome extension bundle prepared.');
  console.log(`Folder: ${targetDir}`);
  if (zipCreated) {
    console.log(`Zip: ${zipPath}`);
  } else {
    console.log('Zip: (skipped; zip manually if needed)');
  }
  console.log(`Upload: ${CHROME_EXTENSION_STORE_UPLOAD_URL}`);
}

main();
