#!/usr/bin/env node
'use strict';
// Build and sign the Windows "Aglit Setup" programs (production and Staging
// variants). Each small exe opens a non-elevated PowerShell and runs the install
// command from packages/web-app/src/installerCommands.json.
//
// Compiles with the C# compiler that ships with Windows (.NET Framework 4), and
// signs with Azure Artifact Signing through the Desktop signer
// (packages/desktop-app/scripts/utils/windows-artifact-signing.cjs). The signing
// selection is the Windows Desktop runner's own native input, so this runs on
// the runner that signs Windows Desktop builds.
// Output: packages/setup-launcher/dist/Aglit-Setup*.exe plus a manifest.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');

const pkg = path.resolve(__dirname, '..');
const root = path.resolve(pkg, '../..');
const commands = require(path.join(root, 'packages/web-app/src/installerCommands.json')).windows;
const version = require(path.join(pkg, 'package.json')).version;
const dist = path.join(pkg, 'dist');
const variants = [
  {channel: 'production', file: 'Aglit-Setup.exe', command: commands.production},
  {channel: 'staging', file: 'Aglit-Setup-Staging.exe', command: commands.staging},
];
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function signingSettings() {
  const signer = require(path.join(root, 'packages/desktop-app/scripts/utils/windows-artifact-signing.cjs'));
  const fromEnvironment = signer.settings();
  if (fromEnvironment) return {signer, value: fromEnvironment};
  const input = path.join(os.homedir(), '.aglit-ai/pipelines/native-inputs/desktop-app/windows.json');
  const descriptor = JSON.parse(fs.readFileSync(input, 'utf8'));
  if (descriptor.windowsSigningPolicy !== 'signed' || !descriptor.artifactSigning) {
    throw Error('This runner does not sign Windows Desktop builds; run Aglit Setup on the signing runner');
  }
  return {signer, value: signer.parseSettings(descriptor.artifactSigning)};
}

function compile(variant, work) {
  const csc = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const generated = path.join(work, `InstallerCommand.${variant.channel}.cs`);
  fs.writeFileSync(generated, `static class InstallerCommand { public const string Value = @"${variant.command.replace(/"/g, '""')}"; }\n`);
  const out = path.join(dist, variant.file);
  const result = spawnSync(csc, ['/nologo', '/target:winexe', '/platform:anycpu', '/optimize+',
    `/win32manifest:${path.join(pkg, 'windows', 'app.manifest')}`,
    `/win32icon:${path.join(root, 'assets', 'icons', 'icon.ico')}`,
    '/reference:System.Windows.Forms.dll', `/out:${out}`,
    path.join(pkg, 'windows', 'AglitSetup.cs'), generated], {encoding: 'utf8', windowsHide: true});
  if (result.error || result.status !== 0) throw Error(`C# compile failed:\n${result.stdout || ''}${result.stderr || ''}`);
  return out;
}

function build() {
  if (process.platform !== 'win32') throw Error('Aglit Setup for Windows builds on Windows only');
  for (const variant of variants) {
    if (/["\r\n]/.test(variant.command) || !/https:\/\/[a-z.]+\/install\.ps1/.test(variant.command)) throw Error('Unexpected Windows install command for ' + variant.channel);
  }
  const {signer, value} = signingSettings();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-setup-windows-'));
  try {
    fs.rmSync(dist, {recursive: true, force: true});
    fs.mkdirSync(dist, {recursive: true});
    const outputs = variants.map(variant => compile(variant, work));
    signer.signFiles(outputs, value);
    const manifest = {kind: 'aglit-setup-launcher-v1', platform: 'windows', version, source: process.env.AGLIT_PIPELINE_SOURCE_COMMIT || null,
      files: variants.map((variant, index) => ({channel: variant.channel, file: variant.file, command: variant.command,
        bytes: fs.statSync(outputs[index]).size, sha256: sha256(outputs[index])}))};
    fs.writeFileSync(path.join(dist, 'windows-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    for (const file of manifest.files) console.log(`Built and signed ${file.file} (${file.channel})`);
  } finally {
    fs.rmSync(work, {recursive: true, force: true});
  }
}

build();
