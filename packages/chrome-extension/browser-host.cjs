'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const HOST = 'com.openai.codexextension';
const store = require('./store-identity.json');
const bundledManifest = require('./manifest.json');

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
      manifest.background?.service_worker !== 'background.js' || !fs.statSync(path.join(root,'codex-background.js')).isFile() ||
      fs.existsSync(metadata) && read(metadata).extensionId !== id) throw Error('Prepared combined Aglit extension required');
  return {root, id, version: manifest.version};
}
function browserRoot() {
  return process.platform === 'darwin' ? path.join(os.homedir(),'Library/Application Support/Google/Chrome') :
    process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/User Data') : path.join(os.homedir(),'.config/google-chrome');
}
function inspect(userData, chromeRoot = browserRoot()) {
  const extension = prepared(userData);
  let profiles = ['Default'];
  try { profiles = [...new Set([...profiles,...Object.keys(read(path.join(chromeRoot,'Local State'),4194304).profile?.info_cache || {})])]; } catch {}
  for (const profile of profiles.filter(n=>/^(Default|Profile [0-9]+)$/.test(n)).slice(0,32)) {
    for (const name of ['Preferences','Secure Preferences']) {
      let settings;
      try { settings = read(path.join(chromeRoot,profile,name),4194304).extensions?.settings || {}; } catch { continue; }
      for (const id of [extension.id, store.extensionId]) {
        const record = settings[id];
        if (!record || typeof record.path !== 'string') continue;
        let root = extension.root;
        if (id === extension.id && path.resolve(record.path) !== path.resolve(root)) continue;
        if (id === store.extensionId) {
          const extensionsRoot = path.join(chromeRoot,profile,'Extensions');
          root = path.resolve(extensionsRoot,record.path);
          if (!root.startsWith(path.join(extensionsRoot,id)+path.sep)) continue;
          let manifest;
          try {
            manifest = read(path.join(root,'manifest.json'));
            if (manifest.key !== store.publicKey || manifest.name !== bundledManifest.name ||
                manifest.version !== extension.version.split('.').slice(0,3).join('.') ||
                !['background.js','codex-background.js'].every(file=>fs.readFileSync(path.join(root,file)).equals(fs.readFileSync(path.join(extension.root,file))))) continue;
          } catch { continue; }
        }
        const disabled = record.state === 0 || Array.isArray(record.disable_reasons) && record.disable_reasons.length > 0;
        const enabled = !disabled && (record.state === 1 || record.state === undefined &&
          (record.disable_reasons === undefined || Array.isArray(record.disable_reasons) && record.disable_reasons.length === 0));
        return {...extension, root, id, installed:true, enabled, disabled, profile};
      }
    }
  }
  return {...extension, installed:false, enabled:false, disabled:false};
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
// Reuse the registered, signed native host. Preserve other extension origins and
// concurrent changes; this does not enable a disabled extension or alter policy.
function register(userData, file = nativeManifest()) {
  const candidate = inspect(userData);
  const extension = candidate.installed ? candidate : prepared(userData), original = fs.readFileSync(file), manifest = read(file);
  if (manifest.name !== HOST || manifest.type !== 'stdio' || !path.isAbsolute(manifest.path) || !fs.statSync(manifest.path).isFile() ||
      !Array.isArray(manifest.allowed_origins) || !manifest.allowed_origins.every(v=>typeof v==='string' && /^chrome-extension:\/\/[a-p]{32}\/$/.test(v))) throw Error('Existing native browser registration required');
  const origin = `chrome-extension://${extension.id}/`;
  if (manifest.allowed_origins.includes(origin)) return extension.id;
  manifest.allowed_origins.push(origin);
  const temporary = file+'.aglit-'+crypto.randomUUID();
  try {
    fs.writeFileSync(temporary,JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});
    if (!fs.readFileSync(file).equals(original)) throw Error('Concurrent native browser registration preserved');
    fs.renameSync(temporary,file);
  } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  return extension.id;
}
module.exports = { inspect, register, nativeManifest };
