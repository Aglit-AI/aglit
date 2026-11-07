#!/usr/bin/env node
'use strict';

// Per-user registration from the promoted managed runtime, or an explicit CLI.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const { prepare } = require('./managed-unpacked.cjs');
const HOST = 'com.aglit.desktop_webauthn';
const EXTENSION_ID = 'iofbnhmcehcinljmjnjgmneadmpjchag';
const usage = 'Usage: node install-webauthn-proxy.cjs --user-data <absolute Aglit userData> [--browser chrome|chromium|edge] [--resources <extension directory>] [--node <absolute Node executable>] [--replacement-accepted <verified extension version>] [--browser-only 1] [--existing-extension-id <original Aglit ID>]';

function main() {
  const options = {};
  const allowed = ['--user-data', '--browser', '--resources', '--node', '--replacement-accepted', '--managed', '--update', '--existing-extension-id', '--browser-only'];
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
  if (['--managed', '--update', '--browser-only'].some(key => options[key] && options[key] !== '1')) throw new Error(usage);
  const manifest = JSON.parse(fs.readFileSync(path.join(resources, 'manifest.json'), 'utf8'));
  if (options['--replacement-accepted'] && options['--replacement-accepted'] !== manifest.version) {
    throw new Error('Acceptance must match the exact inspected extension version.');
  }
  const digest = crypto.createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest().subarray(0, 16);
  const actualId = [...digest].map(byte => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15))).join('');
  if (actualId !== EXTENSION_ID) throw new Error('FIDO2 extension identity did not match the native host.');
  const files = ['manifest.json', 'background.js', 'popup.html', 'popup.js', 'scripts.html', 'scripts.js', 'user-scripts.js', 'managed-update.html', 'managed-update.js', 'managed-unpacked.cjs', 'native-host.cjs'];
  for (const file of files) if (!fs.statSync(path.join(resources, file)).isFile()) throw new Error(`Missing resource: ${file}`);

  if (options['--existing-extension-id']) {
    const store = require('./store-identity.json');
    if (options['--existing-extension-id'] !== store.extensionId || browser !== 'chrome' || options['--managed'] === '1')
      throw new Error('Existing Chrome Aglit identity required.');
    const chromeRoot = process.platform === 'darwin' ? path.join(os.homedir(),'Library/Application Support/Google/Chrome') :
      process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/User Data') :
      path.join(os.homedir(),'.config/google-chrome');
    const state = JSON.parse(fs.readFileSync(path.join(chromeRoot,'Local State'),'utf8'));
    const profiles = [...new Set(['Default',...Object.keys(state.profile?.info_cache || {})])]
      .filter(name=>/^(Default|Profile [0-9]+)$/.test(name)).slice(0,32);
    const installed = new Set();
    for (const profile of profiles) for (const leaf of ['Preferences','Secure Preferences']) {
      try {
        const preferences=JSON.parse(fs.readFileSync(path.join(chromeRoot,profile,leaf),'utf8'));
        const entry=preferences.extensions?.settings?.[store.extensionId];
        if(!entry || typeof entry.path!=='string')continue;
        const base=path.join(chromeRoot,profile,'Extensions',store.extensionId);
        const directory=path.resolve(path.dirname(base),entry.path);
        if(!directory.startsWith(base+path.sep))continue;
        const original=JSON.parse(fs.readFileSync(path.join(directory,'manifest.json'),'utf8'));
        if(original.key===store.publicKey && original.name===manifest.name)installed.add(profile);
      } catch {}
    }
    if(installed.size!==1)throw new Error('The original Aglit store extension must exist in one verified Chrome profile.');
  }
  if (options['--browser-only'] === '1') {
    if (browser !== 'chrome') throw new Error('Open Browser Use requires the original Chrome profile.');
    const prepared = prepare(resources, userData, options['--managed'] === '1', options['--existing-extension-id']);
    const helper = require('./browser-host.cjs');
    const nativeFile = process.platform==='win32' ? path.join(userData,'open-browser-use','ai.aglit.browser_use.json') : helper.nativeManifest(browser);
    helper.register(userData,nativeFile,node);
    process.stdout.write(JSON.stringify({kind:'aglit-open-browser-use-prepared-v1',extensionId:prepared.extensionId,
      version:prepared.version,path:prepared.path,nativeManifest:nativeFile})+'\n');
    return;
  }
  const installDir = path.join(userData, 'webauthn-proxy');
  const prepared = prepare(resources, userData, options['--managed'] === '1', options['--existing-extension-id']);
  const extensionDir = prepared.path;
  const helperPath = path.join(installDir, 'native-host.cjs');
  const configPath = path.join(userData, 'ipc', 'desktop-webauthn.json');
  if (process.platform === 'win32' && [node, helperPath, configPath].some(value => /["%]/.test(value))) {
    throw new Error('Windows native host paths cannot contain quote or percent characters.');
  }
  fs.mkdirSync(installDir, { recursive: true, mode: 0o700 });
  fs.copyFileSync(path.join(resources, 'native-host.cjs'), helperPath);
  fs.copyFileSync(path.join(resources, 'store-identity.json'), path.join(installDir, 'store-identity.json'));
  let wrapper;
  if (process.platform === 'win32') {
    wrapper = path.join(installDir, 'native-host.cmd');
    fs.writeFileSync(wrapper, `@echo off\r\n"${node}" "${helperPath}" --config "${configPath}" --extension-id "${prepared.extensionId}" %*\r\n`);
  } else {
    wrapper = path.join(installDir, 'native-host');
    const quote = value => `'${value.replace(/'/g, `'"'"'`)}'`;
    fs.writeFileSync(wrapper, `#!/bin/sh\nexec ${quote(node)} ${quote(helperPath)} --config ${quote(configPath)} --extension-id ${quote(prepared.extensionId)} "$@"\n`, { mode: 0o700 });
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
    path: wrapper, type: 'stdio', allowed_origins: [...new Set([prepared.extensionId, require('./store-identity.json').extensionId])].map(id => `chrome-extension://${id}/`),
  }, null, 2) + '\n', { mode: 0o600 });
  if (process.platform === 'win32') {
    const key = { chrome: 'Google\\Chrome', chromium: 'Chromium', edge: 'Microsoft\\Edge' }[browser];
    execFileSync('reg.exe', ['add', `HKCU\\Software\\${key}\\NativeMessagingHosts\\${HOST}`, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f'], { stdio: 'pipe' });
  }
  try { if (browser === 'chrome') require('./browser-host.cjs').register(userData, process.platform==='win32' ? path.join(userData,'open-browser-use','ai.aglit.browser_use.json') : require('./browser-host.cjs').nativeManifest(browser), node); }
  catch { process.stderr.write('Combined browser host registration is pending; complete native runtime setup.\n'); }
  if (options['--update'] === '1' && browser === 'chrome') {
    const chromeRoot = process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library/Application Support/Google/Chrome')
      : process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/User Data')
        : path.join(os.homedir(), '.config/google-chrome');
    const read = file => {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4194304) throw new Error('Invalid Chrome profile metadata.');
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    };
    let profiles = [];
    try { profiles = Object.keys(read(path.join(chromeRoot, 'Local State')).profile?.info_cache || {}).filter(name => /^(Default|Profile [0-9]+)$/.test(name)).slice(0, 16); } catch {}
    const profile = profiles.find(name => {
      try {
        const record = read(path.join(chromeRoot, name, 'Preferences')).extensions?.settings?.[prepared.extensionId]
          || read(path.join(chromeRoot, name, 'Secure Preferences')).extensions?.settings?.[prepared.extensionId];
        return record && record.state !== 0 && typeof record.path === 'string' && path.resolve(record.path) === path.resolve(extensionDir);
      } catch { return false; }
    });
    if (profile) {
      // Navigation policy is not the profile's Allow access to file URLs switch.
      // Never rewrite protected Chrome preferences to manufacture that consent.
      const settings = {};
      for (const name of ['Preferences', 'Secure Preferences']) {
        try { Object.assign(settings, read(path.join(chromeRoot, profile, name)).extensions?.settings || {}); } catch {}
      }

    } else process.stderr.write('Prepared extension is not installed in an existing Chrome profile; initial setup is required.\n');
  }
  // Release-owner acceptance follows visible script and FIDO2 checks. Ordinary
  // startup never creates this receipt or removes an existing script manager.
  if (options['--replacement-accepted']) {
    fs.writeFileSync(path.join(installDir, 'replacement-accepted.json'), JSON.stringify({
      version: prepared.version, extensionId: prepared.extensionId, features: ['userScripts', 'webAuthenticationProxy'],
      acceptedAt: new Date().toISOString(),
    }) + '\n', { mode: 0o600 });
  }
  process.stdout.write(`Native host registered for ${browser}.\nLoad this unpacked extension in that browser profile:\n${extensionDir}\nExpected extension ID: ${prepared.extensionId}\nRegistration: ${manifestPath}\nForwarding remains disabled until enabled by an authenticated viewer.\n`);
}

try { main(); }
catch (error) { process.stderr.write(`${error instanceof Error ? error.message : 'Installation failed.'}\n`); process.exitCode = 1; }
