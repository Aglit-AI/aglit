'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFile, execFileSync } = require('node:child_process');
const HOST = 'ai.aglit.browser_use';
const store = require('./store-identity.json');
const bundledManifest = require('./manifest.json');
const browserProfileAccessErrorCode = 'BROWSER_PROFILE_ACCESS_DENIED';

function read(file, limit = 65536) {
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.isSymbolicLink() || st.size > limit || st.nlink !== 1) throw Error('Canonical browser setup file required');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function prepared(userData) {
  const metadata = path.join(userData, 'deploy/chrome-extension-managed/metadata.json');
  const root = fs.existsSync(metadata) ? path.join(path.dirname(metadata), 'unpacked') : path.join(userData, 'chrome-extension');
  const manifest = read(path.join(root, 'manifest.json'));
  const id = [...crypto.createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest().subarray(0,16)]
    .map(b=>String.fromCharCode(97+(b>>4),97+(b&15))).join('');
  if (manifest.name !== bundledManifest.name || !manifest.permissions?.includes('debugger') || !manifest.permissions?.includes('nativeMessaging') ||
      manifest.background?.service_worker !== 'background.js' || !fs.statSync(path.join(root,'open-browser-use-background.js')).isFile() ||
      fs.existsSync(metadata) && read(metadata).extensionId !== id) throw Error('Prepared combined Aglit extension required');
  return {root, id, version: manifest.version};
}
// A user may load a prepared unpacked extension from a more accessible folder.
// Accept that copy only when its complete, bounded file tree matches preparation.
function preparedCopy(candidate, original) {
  try {
    if (!path.isAbsolute(candidate) || fs.realpathSync(candidate) !== path.resolve(candidate)) return false;
    let count = 0, bytes = 0;
    const compare = (left, right, depth = 0) => {
      if (++count > 256 || depth > 16) return false;
      const a = fs.lstatSync(left), b = fs.lstatSync(right);
      if (a.isSymbolicLink() || b.isSymbolicLink()) return false;
      if (a.isDirectory() && b.isDirectory()) {
        const names = fs.readdirSync(left).sort(), copied = fs.readdirSync(right).sort();
        return names.length === copied.length && names.every((name, i) =>
          name === copied[i] && compare(path.join(left, name), path.join(right, name), depth + 1));
      }
      if (!a.isFile() || !b.isFile() || a.nlink !== 1 || b.nlink !== 1 ||
          a.size !== b.size || (bytes += a.size) > 16777216) return false;
      return fs.readFileSync(left).equals(fs.readFileSync(right));
    };
    return compare(original, candidate);
  } catch { return false; }
}
function browserRoot() {
  return process.platform === 'darwin' ? path.join(os.homedir(),'Library/Application Support/Google/Chrome') :
    process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/User Data') : path.join(os.homedir(),'.config/google-chrome');
}
function inspect(userData, chromeRoot = browserRoot()) {
  const extension = prepared(userData);
  let profiles = ['Default'], profileAccessDenied = false;
  const recordAccessFailure = error => {
    if (process.platform === 'darwin' && ['EPERM','EACCES'].includes(error?.code)) profileAccessDenied = true;
  };
  try { profiles = [...new Set([...profiles,...Object.keys(read(path.join(chromeRoot,'Local State'),4194304).profile?.info_cache || {})])]; }
  catch (error) { recordAccessFailure(error); }
  const matches=[];
  for (const profile of profiles.filter(n=>/^(Default|Profile [0-9]+)$/.test(n)).slice(0,32)) {
    for (const name of ['Preferences','Secure Preferences']) {
      let settings;
      try { settings = read(path.join(chromeRoot,profile,name),4194304).extensions?.settings || {}; }
      catch (error) { recordAccessFailure(error); continue; }
      for (const id of [extension.id, store.extensionId]) {
        const record = settings[id];
        if (!record || typeof record.path !== 'string') continue;
        let root = extension.root;
        const preparedPath = id === extension.id && path.isAbsolute(record.path) && path.resolve(record.path) === path.resolve(extension.root);
        const copiedPath = !preparedPath && id === extension.id && record.location === 4 && preparedCopy(record.path, extension.root);
        if (copiedPath) root = path.resolve(record.path);
        if (!preparedPath && !copiedPath && id === store.extensionId) {
          const extensionsRoot = path.join(chromeRoot,profile,'Extensions');
          root = path.resolve(extensionsRoot,record.path);
          if (!root.startsWith(path.join(extensionsRoot,id)+path.sep)) continue;
          let manifest;
          try {
            manifest = read(path.join(root,'manifest.json'));
            if (manifest.key !== store.publicKey || manifest.name !== bundledManifest.name ||
                manifest.version !== extension.version.split('.').slice(0,3).join('.') ||
                !['background.js','open-browser-use-background.js'].every(file=>fs.readFileSync(path.join(root,file)).equals(fs.readFileSync(path.join(extension.root,file))))) continue;
          } catch { continue; }
        } else if (!preparedPath && !copiedPath) continue;
        const disabled = record.state === 0 || Array.isArray(record.disable_reasons) && record.disable_reasons.length > 0;
        const enabled = !disabled && (record.state === 1 || record.state === undefined &&
          (record.disable_reasons === undefined || Array.isArray(record.disable_reasons) && record.disable_reasons.length === 0));
        if(!matches.some(match=>match.id===id && match.profile===profile))matches.push({...extension, root, id, installed:true, enabled, disabled, profile});
      }
    }
  }
  // An unreadable profile could contain another matching extension. Preserve the
  // original-profile ambiguity check instead of declaring the extension absent.
  if (profileAccessDenied) throw Object.assign(Error('macOS blocked access to the original Chrome profile.'), {code:browserProfileAccessErrorCode});
  if(matches.length>1)throw Error('Original Aglit browser profile is ambiguous; preserve installed profiles');
  return matches[0] || {...extension, installed:false, enabled:false, disabled:false};
}
function nativeManifest(browser = 'chrome') {
  if (!['chrome','chromium','edge'].includes(browser)) throw Error('Unsupported native browser');
  if (process.platform === 'win32') {
    const family = {chrome:'Google\\Chrome',chromium:'Chromium',edge:'Microsoft\\Edge'}[browser];
    const output = execFileSync('reg.exe',['query',`HKCU\\Software\\${family}\\NativeMessagingHosts\\${HOST}`,'/ve'],{encoding:'utf8',windowsHide:true});
    const match = output.match(/REG_SZ\s+([^\r\n]+)/);
    if (!match || !path.isAbsolute(match[1].trim())) throw Error('Registered native browser host required');
    return match[1].trim();
  }
  const family = process.platform === 'darwin' ? {chrome:'Google/Chrome',chromium:'Chromium',edge:'Microsoft Edge'}[browser] : {chrome:'google-chrome',chromium:'chromium',edge:'microsoft-edge'}[browser];
  return path.join(os.homedir(),process.platform === 'darwin' ? 'Library/Application Support' : '.config',family,'NativeMessagingHosts',HOST+'.json');
}
// Installation is invoked only by the existing authorized extension installer.
function register(userData, file = process.platform === 'win32' ? path.join(userData,'open-browser-use',HOST+'.json') : nativeManifest('chrome'), node = process.execPath, channel) {
  let extension;
  if (channel === 'managed' || channel === 'store') {
    extension = prepared(userData);
    if (channel === 'store') extension = {...extension, id: store.extensionId};
  } else {
    const candidate = inspect(userData);
    extension = candidate.installed ? candidate : prepared(userData);
  }
  return writeRegistration(userData, file, node, extension);
}
// An installed generation may be retired while Chrome retains this wrapper.
// Refresh only a registration already bound to this profile and known extension;
// do not inspect Chrome profiles or create a browser registration during startup.
function refreshExistingRegistration(userData, node = process.execPath, onUpgrade) {
  let file;
  try { file = nativeManifest('chrome'); }
  catch (error) {
    if (process.platform === 'win32' && error.status === 1) return false;
    throw error;
  }
  if (!fs.existsSync(file)) return false;
  const profile = fs.realpathSync(userData);
  const root = path.join(profile, 'open-browser-use');
  const wrapper = path.join(root, process.platform === 'win32' ? 'native-host.cmd' : 'native-host');
  const owned = (entry, directory = false) => {
    const st = fs.lstatSync(entry);
    return !st.isSymbolicLink() && (directory ? st.isDirectory() : st.isFile() && st.nlink === 1) &&
      (typeof process.getuid !== 'function' || st.uid === process.getuid() && (st.mode & 0o022) === 0) &&
      fs.realpathSync(entry) === path.resolve(entry);
  };
  const existing = read(file);
  if (profile !== path.resolve(userData) || !owned(root, true) || !owned(file) || !owned(wrapper) ||
      process.platform === 'win32' && file !== path.join(root, HOST+'.json') ||
      existing.name !== HOST || existing.type !== 'stdio' || existing.path !== wrapper ||
      !Array.isArray(existing.allowed_origins) || existing.allowed_origins.length !== 1)
    throw Error('A different native browser registration was preserved');
  if (process.platform === 'win32') require('./open-browser-use-windows.cjs').windowsCall('verify-directory',root);
  const extension = prepared(userData);
  const id = [extension.id, store.extensionId].find(value =>
    existing.allowed_origins[0] === `chrome-extension://${value}/`);
  if (!id) throw Error('A different native browser registration was preserved');
  // Check only the validated private wrapper, before replacing its runtime path.
  const upgraded = onUpgrade && process.platform === 'darwin' &&
    fs.statSync(wrapper).size <= 8192 && !fs.readFileSync(wrapper, 'utf8').includes(node);
  writeRegistration(userData, file, node, {...extension, id}, true);
  if (upgraded) onUpgrade();
  return true;
}
// A mini computer guest has one Aglit owner. A Chrome registration left by
// another Aglit install of this user (its own open-browser-use wrapper) is moved
// aside so the owner can register. Any other registration is preserved.
function replaceRetiredAglitRegistration(userData) {
  if (process.platform !== 'darwin') return false;
  const file = nativeManifest('chrome');
  if (!fs.existsSync(file)) return false;
  const existing = read(file);
  const wrapper = path.join(fs.realpathSync(userData), 'open-browser-use', 'native-host');
  if (existing.name !== HOST || typeof existing.path !== 'string' || !path.isAbsolute(existing.path) || existing.path === wrapper ||
      path.basename(existing.path) !== 'native-host' || path.basename(path.dirname(existing.path)) !== 'open-browser-use') return false;
  if (fs.existsSync(existing.path)) {
    const st = fs.lstatSync(existing.path);
    if (!st.isFile() || st.size > 8192 || !fs.readFileSync(existing.path, 'utf8').includes('open-browser-use-native-host.cjs')) return false;
  }
  fs.renameSync(file, file + '.retired-' + Date.now());
  return true;
}
function writeRegistration(userData, file, node, extension, existingOnly = false) {
  const root = path.join(fs.realpathSync(userData), 'open-browser-use');
  if (!existingOnly) {
    fs.mkdirSync(root, {recursive:true,mode:0o700});
    if(process.platform==='win32')require('./open-browser-use-windows.cjs').windowsCall('protect-directory',root);
  }
  const helper = path.join(__dirname, 'open-browser-use-native-host.cjs');
  if (!path.isAbsolute(node) || !fs.statSync(node).isFile() || !fs.statSync(helper).isFile())
    throw Error('Packaged native browser runtime required');
  let wrapper;
  // Chrome launches the wrapper outside Electron's environment. Electron
  // needs Node mode to run the stdio helper, and standalone Node ignores it.
  if (process.platform === 'win32') {
    if([node,helper,userData].some(value=>/["%\r\n]/.test(value)))throw Error('Unsupported native host path');
    wrapper=path.join(root,'native-host.cmd');
    fs.writeFileSync(wrapper,'@echo off\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"'+node+'" "'+helper+'" "'+userData+'" "'+extension.id+'" %*\r\n');
  } else {
    const quote = value => "'" + value.replace(/'/g, "'\"'\"'") + "'";
    wrapper = path.join(root,'native-host');
    fs.writeFileSync(wrapper, '#!/bin/sh\nexport ELECTRON_RUN_AS_NODE=1\nexec '+quote(node)+' '+quote(helper)+' '+quote(userData)+' '+quote(extension.id)+' "$@"\n', {mode:0o700});
    if (!existingOnly) fs.chmodSync(wrapper,0o700);
  }
  if (existingOnly) return extension.id;
  if (fs.existsSync(file)) {
    const existing=read(file);
    if(existing.name!==HOST || existing.path!==wrapper)
      throw Error('A different native browser registration was preserved');
  }
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  const manifest={name:HOST,description:'Aglit Open Browser Use native transport',type:'stdio',
    path:wrapper,allowed_origins:[`chrome-extension://${extension.id}/`]};
  const temporary=file+'.aglit-'+crypto.randomUUID();
  try {
    fs.writeFileSync(temporary,JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});
    fs.renameSync(temporary,file);
  }finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
  if(process.platform==='win32'){
    const family=file.includes('Microsoft')?'Microsoft\\Edge':'Google\\Chrome';
    execFileSync('reg.exe',['add',`HKCU\\Software\\${family}\\NativeMessagingHosts\\${HOST}`,'/ve','/t','REG_SZ','/d',file,'/f'],{windowsHide:true,stdio:'pipe'});
  }
  return extension.id;
}
// Chrome starts an extension worker only for a browser event. In an idle Chrome
// (a demo VM after an update) the worker can stay stopped, and with it the
// native host. Loading the extension's own page starts the worker, which then
// reconnects. Only the extension already registered for this profile is opened.
// Chrome's own install records, then its standard install folders.
function resolveWindowsChrome() {
  for (const hive of ['HKCU', 'HKLM']) {
    try {
      const output = execFileSync('reg.exe', ['query', hive + '\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe', '/ve'],
        {encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore']});
      const found = output.match(/REG_SZ\s+([^\r\n]+)/)?.[1].trim().replace(/^"|"$/g, '');
      if (found && path.isAbsolute(found) && fs.existsSync(found)) return found;
    } catch {}
  }
  for (const base of [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]) {
    const candidate = base && path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe');
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  throw Error('Google Chrome is not installed');
}
function wakeRegisteredExtension(userData) {
  if (!['darwin', 'win32'].includes(process.platform)) return Promise.resolve(false);
  let file;
  try { file = nativeManifest('chrome'); } catch { return Promise.resolve(false); }
  if (!fs.existsSync(file)) return Promise.resolve(false);
  const existing = read(file);
  const wrapper = path.join(fs.realpathSync(userData), 'open-browser-use', process.platform === 'win32' ? 'native-host.cmd' : 'native-host');
  const origins = Array.isArray(existing.allowed_origins) ? existing.allowed_origins : [];
  const match = origins.length === 1 && /^chrome-extension:\/\/([a-p]{32})\/$/.exec(origins[0]);
  const samePath = process.platform === 'win32' ? String(existing.path).toLowerCase() === wrapper.toLowerCase() : existing.path === wrapper;
  if (existing.name !== HOST || !samePath || !match) return Promise.resolve(false);
  const page = 'chrome-extension://' + match[1] + '/popup.html';
  if (process.platform === 'win32') {
    const chrome = resolveWindowsChrome();
    // A running Chrome takes the page and this launcher exits; a closed one stays open.
    return new Promise((resolve, reject) => {
      const child = require('node:child_process').spawn(chrome, [page], {detached: true, stdio: 'ignore', windowsHide: false});
      child.once('error', reject);
      child.once('spawn', () => { child.unref(); resolve(true); });
    });
  }
  const bundle = require('./open-browser-use-native-host.cjs').resolveMacChromeBundle();
  return new Promise((resolve, reject) => {
    // -g keeps Chrome behind the person's current app.
    execFile('/usr/bin/open', ['-g', '-a', bundle, page],
      {timeout: 10000}, error => error ? reject(error) : resolve(true));
  });
}
module.exports = { nativeHost: HOST, browserProfileAccessErrorCode, inspect, register, refreshExistingRegistration, replaceRetiredAglitRegistration, wakeRegisteredExtension, nativeManifest, resolveConnection: require('./open-browser-use-native-host.cjs').resolveConnection, resolveMacChromeBundle: require('./open-browser-use-native-host.cjs').resolveMacChromeBundle };
