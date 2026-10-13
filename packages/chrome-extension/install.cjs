#!/usr/bin/env node
'use strict';

// Per-user registration from the promoted managed runtime, or an explicit CLI.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const HOST = 'com.aglit.desktop_webauthn';
const EXTENSION_ID = 'iofbnhmcehcinljmjnjgmneadmpjchag';
const usage = 'Usage: node install-webauthn-proxy.cjs --user-data <absolute Aglit userData> [--browser chrome|chromium|edge] [--resources <extension directory>] [--node <absolute Node executable>] [--replacement-accepted <verified extension version>]';

function main() {
  const options = {};
  const allowed = ['--user-data', '--browser', '--resources', '--node', '--replacement-accepted'];
  for (let index = 2; index < process.argv.length; index += 2) {
    const key = process.argv[index];
    const value = process.argv[index + 1];
    if (!allowed.includes(key) || Object.hasOwn(options, key) || !value || value.startsWith('--')) throw new Error(usage);
    options[key] = value;
  }
  const userData = options['--user-data'];
  const browser = options['--browser'] || 'chrome';
  const resources = options['--resources'] || __dirname;
  const node = options['--node'] || process.execPath;
  if (!userData || ![userData, resources, node].every(value => path.isAbsolute(value) && !/[\r\n\0]/.test(value)) ||
      !['chrome', 'chromium', 'edge'].includes(browser) || !['darwin', 'linux', 'win32'].includes(process.platform)) throw new Error(usage);
  if (!fs.statSync(node).isFile()) throw new Error('The selected Node executable is not a file.');
  const manifest = JSON.parse(fs.readFileSync(path.join(resources, 'manifest.json'), 'utf8'));
  if (options['--replacement-accepted'] && options['--replacement-accepted'] !== manifest.version) {
    throw new Error('Acceptance must match the exact inspected extension version.');
  }
  const digest = crypto.createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest().subarray(0, 16);
  const actualId = [...digest].map(byte => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15))).join('');
  if (actualId !== EXTENSION_ID) throw new Error('FIDO2 extension identity did not match the native host.');
  const files = ['manifest.json', 'background.js', 'popup.html', 'popup.js', 'scripts.html', 'scripts.js', 'user-scripts.js', 'native-host.cjs'];
  for (const file of files) if (!fs.statSync(path.join(resources, file)).isFile()) throw new Error(`Missing resource: ${file}`);

  const installDir = path.join(userData, 'webauthn-proxy');
  const extensionDir = path.join(installDir, 'extension');
  const helperPath = path.join(installDir, 'native-host.cjs');
  const configPath = path.join(userData, 'ipc', 'desktop-webauthn.json');
  if (process.platform === 'win32' && [node, helperPath, configPath].some(value => /["%]/.test(value))) {
    throw new Error('Windows native host paths cannot contain quote or percent characters.');
  }
  fs.mkdirSync(extensionDir, { recursive: true, mode: 0o700 });
  for (const file of files.filter(file => file !== 'native-host.cjs')) {
    fs.copyFileSync(path.join(resources, file), path.join(extensionDir, file));
  }
  fs.cpSync(path.join(resources, 'icons'), path.join(extensionDir, 'icons'), { recursive: true });
  fs.copyFileSync(path.join(resources, 'native-host.cjs'), helperPath);
  let wrapper;
  if (process.platform === 'win32') {
    wrapper = path.join(installDir, 'native-host.cmd');
    fs.writeFileSync(wrapper, `@echo off\r\n"${node}" "${helperPath}" --config "${configPath}" %*\r\n`);
  } else {
    wrapper = path.join(installDir, 'native-host');
    const quote = value => `'${value.replace(/'/g, `'"'"'`)}'`;
    fs.writeFileSync(wrapper, `#!/bin/sh\nexec ${quote(node)} ${quote(helperPath)} --config ${quote(configPath)} "$@"\n`, { mode: 0o700 });
    fs.chmodSync(wrapper, 0o700);
  }
  let manifestDir;
  if (process.platform === 'darwin') {
    const browserDir = { chrome: 'Google/Chrome', chromium: 'Chromium', edge: 'Microsoft Edge' }[browser];
    manifestDir = path.join(os.homedir(), 'Library/Application Support', browserDir, 'NativeMessagingHosts');
  } else if (process.platform === 'linux') {
    const browserDir = { chrome: 'google-chrome', chromium: 'chromium', edge: 'microsoft-edge' }[browser];
    manifestDir = path.join(os.homedir(), '.config', browserDir, 'NativeMessagingHosts');
  } else manifestDir = installDir;
  fs.mkdirSync(manifestDir, { recursive: true, mode: 0o700 });
  const manifestPath = path.join(manifestDir, `${HOST}.json`);
  fs.writeFileSync(manifestPath, JSON.stringify({
    name: HOST, description: 'Aglit FIDO2 desktop stream native transport',
    path: wrapper, type: 'stdio', allowed_origins: [EXTENSION_ID, 'bbobmchijgohbkajmidhccpdgmdfinno'].map(id => `chrome-extension://${id}/`),
  }, null, 2) + '\n', { mode: 0o600 });
  if (process.platform === 'win32') {
    const key = { chrome: 'Google\\Chrome', chromium: 'Chromium', edge: 'Microsoft\\Edge' }[browser];
    execFileSync('reg.exe', ['add', `HKCU\\Software\\${key}\\NativeMessagingHosts\\${HOST}`, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f'], { stdio: 'pipe' });
  }
  // Release-owner acceptance follows visible script and FIDO2 checks. Ordinary
  // startup never creates this receipt or removes an existing script manager.
  if (options['--replacement-accepted']) {
    fs.writeFileSync(path.join(installDir, 'replacement-accepted.json'), JSON.stringify({
      version: manifest.version, features: ['userScripts', 'webAuthenticationProxy'],
      acceptedAt: new Date().toISOString(),
    }) + '\n', { mode: 0o600 });
  }
  process.stdout.write(`Native host registered for ${browser}.\nLoad this unpacked extension in that browser profile:\n${extensionDir}\nExpected extension ID: ${EXTENSION_ID}\nRegistration: ${manifestPath}\nNo browser was started and no forwarding was enabled.\n`);
}

try { main(); }
catch (error) { process.stderr.write(`${error instanceof Error ? error.message : 'Installation failed.'}\n`); process.exitCode = 1; }
