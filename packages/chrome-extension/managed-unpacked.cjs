'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const derive = key => [...crypto.createHash('sha256').update(key).digest().subarray(0, 16)]
  .map(byte => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15))).join('');

function prepare(resources, userData, managed) {
  const root = path.join(userData, 'deploy', 'chrome-extension-managed');
  const metadataPath = path.join(root, 'metadata.json');
  const keyPath = path.join(root, 'managed-extension.pem');
  const manifest = JSON.parse(fs.readFileSync(path.join(resources, 'manifest.json'), 'utf8'));
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  let publicKey = Buffer.from(manifest.key, 'base64');
  const existing = fs.existsSync(metadataPath);
  if (managed || existing) {
    if (existing && !fs.existsSync(keyPath)) throw new Error('Existing managed extension key is missing; identity must be recovered in place.');
    if (!fs.existsSync(keyPath)) {
      const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
      fs.writeFileSync(keyPath, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
    }
    const stat = fs.lstatSync(keyPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384) throw new Error('Invalid managed extension key file.');
    publicKey = crypto.createPublicKey(crypto.createPrivateKey(fs.readFileSync(keyPath))).export({ type: 'spki', format: 'der' });
    if (existing && JSON.parse(fs.readFileSync(metadataPath, 'utf8')).extensionId !== derive(publicKey)) {
      throw new Error('Managed extension identity does not match its existing key.');
    }
  }
  const extensionId = derive(publicKey);
  const target = managed || existing ? path.join(root, 'unpacked') : path.join(userData, 'chrome-extension');
  const lock = path.join(root, '.unpacked-prepare.lock');
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const owner = Number(fs.readFileSync(lock, 'utf8'));
    if (!Number.isSafeInteger(owner) || owner <= 0) throw new Error('Invalid extension preparation lock.');
    try { process.kill(owner, 0); throw new Error('Extension preparation is already running.'); }
    catch (probe) { if (probe.code !== 'ESRCH') throw probe; }
    fs.unlinkSync(lock); fd = fs.openSync(lock, 'wx', 0o600);
  }
  fs.writeFileSync(fd, String(process.pid));
  const stage = path.join(root, `.unpacked-stage-${crypto.randomUUID()}`);
  const hash = crypto.createHash('sha256');
  const browserFiles = ["assets/codex-work-sidepanel-5HNvaIW9.css", "assets/edge-ss8wdWNR.svg", "assets/microphone-permission-ku1E_AUN.css", "assets/waiting-room-B8ErwGS9.css", "assets/zxing_reader-vui-RP1A.wasm", "background.js", "chunks/_virtual_wxt-html-plugins-vINxzu2L.js", "chunks/browser-accessibility-xrpAC-cb.js", "chunks/chunk-BbOYAc3o.js", "chunks/codex-work-sidepanel-CCrbBg1a.js", "chunks/google-workspace-BnXIlG7d.js", "chunks/js-kernel-BCcxYUuj.js", "chunks/js-kernel-host-B4ilWFF8.js", "chunks/js-kernel-offscreen-7jIPJNl2.js", "chunks/microphone-permission-KvJdhEAR.js", "chunks/protocol-DmTED-28.js", "chunks/sentry-DA6_M-2w.js", "chunks/src-B7kAvDDE.js", "chunks/waiting-room-CDU_ZquZ.js", "codex-background.js", "codex-work-sidepanel.html", "codex/build-info.json", "content-scripts/chatgpt-website.js", "content-scripts/codex-work-preload.js", "content-scripts/codex.js", "content-scripts/foreign-frame-monitor.js", "content-scripts/side-chat-tab-mentions.js", "images/app-icon.png", "images/cursor-chat.png", "images/icon128.png", "images/icon16.png", "images/icon32.png", "images/icon48.png", "js-kernel-host.html", "js-kernel-offscreen.html", "js-kernel.html", "managed-update.html", "managed-update.js", "microphone-permission.html", "popup.html", "popup.js", "scripts.html", "scripts.js", "side-panel-loading.html", "user-scripts.js", "waiting-room.html"];
  try {
    fs.mkdirSync(stage, { mode: 0o700 });
    for (const name of browserFiles) {
      const source = path.join(resources, name);
      if (!fs.lstatSync(source).isFile()) throw new Error(`Missing extension resource: ${name}`);
      const bytes = fs.readFileSync(source); hash.update(name); hash.update(bytes);
      fs.mkdirSync(path.dirname(path.join(stage, name)), { recursive: true });
      fs.writeFileSync(path.join(stage, name), bytes);
    }
    fs.cpSync(path.join(resources, 'icons'), path.join(stage, 'icons'), { recursive: true });
    for (const name of Object.values(manifest.icons || {})) { hash.update(name); hash.update(fs.readFileSync(path.join(stage, name))); }
    const prepared = { ...manifest, key: publicKey.toString('base64') };
    delete prepared.update_url;
    const text = JSON.stringify(prepared, null, 2) + '\n';
    hash.update(text); fs.writeFileSync(path.join(stage, 'manifest.json'), text);
    if (!fs.existsSync(target)) fs.renameSync(stage, target);
    else if (process.platform === 'darwin') {
      execFileSync('/usr/bin/python3', ['-c', 'import ctypes,os,sys\nlibc=ctypes.CDLL(None,use_errno=True)\nf=libc.renameatx_np\nf.argtypes=[ctypes.c_int,ctypes.c_char_p,ctypes.c_int,ctypes.c_char_p,ctypes.c_uint]\nf.restype=ctypes.c_int\nif f(-2,os.fsencode(sys.argv[1]),-2,os.fsencode(sys.argv[2]),2)!=0: raise OSError(ctypes.get_errno(),"Extension directory exchange failed")', stage, target], { timeout: 10000, stdio: 'ignore' });
    } else {
      // The old worker stays in memory. Publish complete files atomically and
      // manifest last; only the verified private updater activates new code.
      const publish = directory => {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
          if (entry.name === 'manifest.json') continue;
          const source = path.join(directory, entry.name);
          const destination = path.join(target, path.relative(stage, source));
          if (entry.isDirectory()) { fs.mkdirSync(destination, { recursive: true }); publish(source); }
          else fs.renameSync(source, destination);
        }
      };
      publish(stage); fs.renameSync(path.join(stage, 'manifest.json'), path.join(target, 'manifest.json'));
    }
    const metadata = { extensionId, version: manifest.version, sourceHash: hash.digest('hex'), generatedAt: new Date().toISOString() };
    const temporary = metadataPath + `.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(metadata) + '\n', { mode: 0o600 });
    if (managed || existing) fs.renameSync(temporary, metadataPath); else fs.unlinkSync(temporary);
    return { extensionId, version: manifest.version, path: target };
  } finally { fs.rmSync(stage, { recursive: true, force: true }); fs.closeSync(fd); fs.unlinkSync(lock); }
}
// Self-contained so the authenticated Pipeline guest collector can serialize the
// exact source-owned reader. Caller paths select only the already-admitted native
// resource/userData roots; this function grants no authority on its own.
function inspectManagedExtensionNative(options) {
  const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
  const deny = () => { throw new Error('Managed extension native evidence unavailable'); };
  const closed = (v, names) => v && typeof v === 'object' && !Array.isArray(v) &&
    Object.keys(v).length === names.length && names.every(k => Object.hasOwn(v, k));
  if (!closed(options, options?.mode === 'package' ? ['mode','resourcesPath','userDataPath'] :
      ['mode','resourcesPath','userDataPath','runtime','expectedTree']) ||
      !['package','observation'].includes(options.mode) ||
      ![options.resourcesPath,options.userDataPath].every(p => typeof p === 'string' && path.isAbsolute(p) && !/[\r\n\0]/.test(p))) deny();
  const same = (a,b) => ['dev','ino','size','mtimeMs','ctimeMs','nlink','mode','uid'].every(k => a[k] === b[k]);
  const sha = b => crypto.createHash('sha256').update(b).digest('hex');
  const directory = p => { const s = fs.lstatSync(p); if (!s.isDirectory() || s.isSymbolicLink() || fs.realpathSync(p) !== p) deny(); };
  const read = (p, max, privateFile = false) => {
    const s = fs.lstatSync(p);
    if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1 || s.size < 1 || s.size > max || fs.realpathSync(p) !== p ||
        privateFile && process.platform !== 'win32' && (s.uid !== process.getuid() || (s.mode & 0o077))) deny();
    const fd = fs.openSync(p, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    try {
      if (!same(s, fs.fstatSync(fd))) deny();
      const bytes = Buffer.alloc(s.size + 1), n = fs.readSync(fd, bytes, 0, bytes.length, 0);
      if (n !== s.size || !same(s, fs.fstatSync(fd)) || !same(s, fs.lstatSync(p))) deny();
      return bytes.subarray(0,n);
    } finally { fs.closeSync(fd); }
  };
  const resource = path.join(options.resourcesPath,'chrome-extension'); directory(resource);
  const names = ["README.md", "assets/codex-work-sidepanel-5HNvaIW9.css", "assets/edge-ss8wdWNR.svg", "assets/microphone-permission-ku1E_AUN.css", "assets/waiting-room-B8ErwGS9.css", "assets/zxing_reader-vui-RP1A.wasm", "background.js", "browser-host.cjs", "chunks/_virtual_wxt-html-plugins-vINxzu2L.js", "chunks/browser-accessibility-xrpAC-cb.js", "chunks/chunk-BbOYAc3o.js", "chunks/codex-work-sidepanel-CCrbBg1a.js", "chunks/google-workspace-BnXIlG7d.js", "chunks/js-kernel-BCcxYUuj.js", "chunks/js-kernel-host-B4ilWFF8.js", "chunks/js-kernel-offscreen-7jIPJNl2.js", "chunks/microphone-permission-KvJdhEAR.js", "chunks/protocol-DmTED-28.js", "chunks/sentry-DA6_M-2w.js", "chunks/src-B7kAvDDE.js", "chunks/waiting-room-CDU_ZquZ.js", "codex-background.js", "codex-work-sidepanel.html", "codex/build-info.json", "content-scripts/chatgpt-website.js", "content-scripts/codex-work-preload.js", "content-scripts/codex.js", "content-scripts/foreign-frame-monitor.js", "content-scripts/side-chat-tab-mentions.js", "icons/icon-128x128.png", "icons/icon-16x16.png", "icons/icon-32x32.png", "icons/icon-48x48.png", "images/app-icon.png", "images/cursor-chat.png", "images/icon128.png", "images/icon16.png", "images/icon32.png", "images/icon48.png", "install.cjs", "js-kernel-host.html", "js-kernel-offscreen.html", "js-kernel.html", "managed-unpacked.cjs", "managed-update.html", "managed-update.js", "manifest.json", "microphone-permission.html", "native-host.cjs", "popup.html", "popup.js", "scripts.html", "scripts.js", "side-panel-loading.html", "store-identity.json", "upstream-receipt.json", "user-scripts.js", "waiting-room.html"];
  const closure = (root, expected) => {
    directory(root); const before = fs.lstatSync(root), entries = fs.readdirSync(root);
    if (entries.length !== expected.length || entries.some(n => !expected.includes(n)) || !same(before,fs.lstatSync(root))) deny();
  };
  const treeClosure = (root, files) => {
    const directories = new Set(['']);
    for (const file of files) { let parent = path.posix.dirname(file); while (parent !== '.') { directories.add(parent); parent = path.posix.dirname(parent); } }
    for (const dir of directories) closure(path.join(root,dir), [...new Set(files.filter(n=>n.startsWith(dir ? dir+'/' : '')).map(n=>n.slice(dir ? dir.length+1 : 0).split('/')[0]))]);
  };
  const checkClosure = () => {
    treeClosure(resource, [...names, 'packaging-receipt.json']);
  };
  checkClosure();
  const receiptBytes = read(path.join(resource,'packaging-receipt.json'),16384), receipt = JSON.parse(receiptBytes);
  if (!closed(receipt,['kind','sourceCommit','extensionTreeOid','revisionCount','version','files']) ||
      receipt.kind !== 'aglit-shared-packaged-chrome-extension-v1' || typeof receipt.sourceCommit !== 'string' || !/^[0-9a-f]{40}$/.test(receipt.sourceCommit) ||
      typeof receipt.extensionTreeOid !== 'string' || !/^[0-9a-f]{40}$/.test(receipt.extensionTreeOid) || !Number.isSafeInteger(receipt.revisionCount) ||
      receipt.revisionCount < 1 || receipt.revisionCount > 65535 || typeof receipt.version !== 'string' || !/^\d+(\.\d+){3}$/.test(receipt.version) ||
      !Array.isArray(receipt.files) || receipt.files.length !== names.length || new Set(receipt.files.map(r=>r.path)).size !== 17) deny();
  const versionParts=receipt.version.split('.');
  if (versionParts.some(p=>!/^(0|[1-9][0-9]*)$/.test(p)||Number(p)>65535) || versionParts[3]!==String(receipt.revisionCount)) deny();
  const blobs = new Map();
  for (const [index,row] of receipt.files.entries()) {
    if (!closed(row,['path','bytes','sha256']) || names[index]!==row.path || !Number.isSafeInteger(row.bytes) ||
        row.bytes < 1 || row.bytes > 16777216 || typeof row.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(row.sha256)) deny();
    const b = read(path.join(resource,row.path),16777216);
    if (b.length !== row.bytes || sha(b) !== row.sha256) deny();
    blobs.set(row.path,b);
  }
  const manifest = JSON.parse(blobs.get('manifest.json'));
  if (manifest.manifest_version !== 3 || manifest.version !== receipt.version) deny();
  const root = path.join(options.userDataPath,'deploy','chrome-extension-managed'); directory(root);
  const metadataBytes = read(path.join(root,'metadata.json'),4096,true), metadata = JSON.parse(metadataBytes);
  const key = read(path.join(root,'managed-extension.pem'),16384,true);
  const publicKey = crypto.createPublicKey(crypto.createPrivateKey(key)).export({type:'spki',format:'der'});
  const id = [...crypto.createHash('sha256').update(publicKey).digest().subarray(0,16)].map(b=>String.fromCharCode(97+(b>>4),97+(b&15))).join('');
  if (!closed(metadata,['extensionId','version','sourceHash','generatedAt']) || metadata.extensionId !== id ||
      metadata.version !== receipt.version || typeof metadata.sourceHash !== 'string' || !/^[0-9a-f]{64}$/.test(metadata.sourceHash) ||
      typeof metadata.generatedAt !== 'string' || !Number.isFinite(Date.parse(metadata.generatedAt))) deny();
  const unpacked = path.join(root,'unpacked'); directory(unpacked);
  const browserFiles = ["assets/codex-work-sidepanel-5HNvaIW9.css", "assets/edge-ss8wdWNR.svg", "assets/microphone-permission-ku1E_AUN.css", "assets/waiting-room-B8ErwGS9.css", "assets/zxing_reader-vui-RP1A.wasm", "background.js", "chunks/_virtual_wxt-html-plugins-vINxzu2L.js", "chunks/browser-accessibility-xrpAC-cb.js", "chunks/chunk-BbOYAc3o.js", "chunks/codex-work-sidepanel-CCrbBg1a.js", "chunks/google-workspace-BnXIlG7d.js", "chunks/js-kernel-BCcxYUuj.js", "chunks/js-kernel-host-B4ilWFF8.js", "chunks/js-kernel-offscreen-7jIPJNl2.js", "chunks/microphone-permission-KvJdhEAR.js", "chunks/protocol-DmTED-28.js", "chunks/sentry-DA6_M-2w.js", "chunks/src-B7kAvDDE.js", "chunks/waiting-room-CDU_ZquZ.js", "codex-background.js", "codex-work-sidepanel.html", "codex/build-info.json", "content-scripts/chatgpt-website.js", "content-scripts/codex-work-preload.js", "content-scripts/codex.js", "content-scripts/foreign-frame-monitor.js", "content-scripts/side-chat-tab-mentions.js", "images/app-icon.png", "images/cursor-chat.png", "images/icon128.png", "images/icon16.png", "images/icon32.png", "images/icon48.png", "js-kernel-host.html", "js-kernel-offscreen.html", "js-kernel.html", "managed-update.html", "managed-update.js", "microphone-permission.html", "popup.html", "popup.js", "scripts.html", "scripts.js", "side-panel-loading.html", "user-scripts.js", "waiting-room.html"];
  treeClosure(unpacked,[...browserFiles,'icons/icon-128x128.png','icons/icon-16x16.png','icons/icon-32x32.png','icons/icon-48x48.png','manifest.json']);
  const icons = ['icons/icon-128x128.png','icons/icon-16x16.png','icons/icon-32x32.png','icons/icon-48x48.png'];
  closure(path.join(unpacked,'icons'),icons.map(n=>n.slice(6)));
  const hash = crypto.createHash('sha256');
  for (const name of browserFiles) { const b = read(path.join(unpacked,name),16777216); if (!b.equals(blobs.get(name))) deny(); hash.update(name).update(b); }
  if (!manifest.icons || Object.values(manifest.icons).length !== 4 || new Set(Object.values(manifest.icons)).size !== 4 || Object.values(manifest.icons).some(n=>!icons.includes(n))) deny();
  for (const name of Object.values(manifest.icons)) { const b = read(path.join(unpacked,name),16777216); if (!b.equals(blobs.get(name))) deny(); hash.update(name).update(b); }
  const prepared = {...manifest,key:publicKey.toString('base64')}; delete prepared.update_url;
  const preparedBytes = Buffer.from(JSON.stringify(prepared,null,2)+'\n');
  if (!read(path.join(unpacked,'manifest.json'),16384).equals(preparedBytes)) deny();
  hash.update(preparedBytes);
  if (hash.digest('hex') !== metadata.sourceHash || !read(path.join(options.userDataPath,'webauthn-proxy','native-host.cjs'),16777216).equals(blobs.get('native-host.cjs'))) deny();
  checkClosure();
  if (!read(path.join(root,'metadata.json'),4096,true).equals(metadataBytes) || !read(path.join(resource,'packaging-receipt.json'),16384).equals(receiptBytes)) deny();
  const packaged = {packagedSourceCommit:receipt.sourceCommit,extensionTreeOid:receipt.extensionTreeOid,version:receipt.version,
    packagingReceiptSha256:sha(receiptBytes),managedSourceSha256:metadata.sourceHash,extensionId:id};
  if (options.mode === 'package') return packaged;
  const runtime = options.runtime;
  if (!closed(runtime,['deviceId','generationId','sourceCommit','pid']) || typeof runtime.deviceId !== 'string' || !/^[0-9a-f]{16}$/.test(runtime.deviceId) ||
      typeof runtime.generationId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(runtime.generationId) || typeof runtime.sourceCommit !== 'string' || !/^[0-9a-f]{40}$/.test(runtime.sourceCommit) ||
      !Number.isSafeInteger(runtime.pid) || runtime.pid < 1 || typeof options.expectedTree !== 'string' || !/^[0-9a-f]{40}$/.test(options.expectedTree) || packaged.extensionTreeOid !== options.expectedTree) deny();
  const file = path.join(options.userDataPath,'ipc','managed-extension-observation.json'), bytes = read(file,16384,true), evidence = JSON.parse(bytes);
  if (process.platform === 'win32') {
    const script = "$ErrorActionPreference='Stop';$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$a=Get-Acl -LiteralPath $env:AGLIT_EXTENSION_RECEIPT;if(([Security.Principal.NTAccount]$a.Owner).Translate([Security.Principal.SecurityIdentifier]).Value -ne $sid){exit 1};foreach($r in $a.Access){if($r.AccessControlType -eq 'Allow' -and $r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -notin @($sid,'S-1-5-18','S-1-5-32-544')){exit 1}};[Console]::Out.Write('private')";
    if (require('node:child_process').execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{env:{...process.env,AGLIT_EXTENSION_RECEIPT:file},encoding:'utf8',timeout:5000,maxBuffer:4096,windowsHide:true}) !== 'private') deny();
  }
  if (!closed(evidence,['kind','checkedAt','deviceId','generationId','sourceCommit','runtimePid','runtimeBirthDigest','package','live','profileAuthority']) ||
      evidence.kind !== 'aglit-managed-extension-native-observation-v1' || evidence.profileAuthority !== 'unproven' ||
      evidence.deviceId !== runtime.deviceId || evidence.generationId !== runtime.generationId || evidence.sourceCommit !== runtime.sourceCommit || evidence.runtimePid !== runtime.pid ||
      !Number.isSafeInteger(evidence.checkedAt) || Date.now()-evidence.checkedAt > 90000 || evidence.checkedAt > Date.now()+5000 ||
      !closed(evidence.package,Object.keys(packaged)) || Object.keys(packaged).some(k=>packaged[k]!==evidence.package[k])) deny();
  const live = evidence.live;
  if (!closed(live,['checkedAt','socketId','nonce','extensionId','extensionVersion','fileAccess','userScriptsAvailable']) ||
      !Number.isSafeInteger(live.checkedAt) || live.checkedAt > evidence.checkedAt || evidence.checkedAt-live.checkedAt > 10000 ||
      typeof live.socketId !== 'string' || !/^[0-9a-f-]{36}$/.test(live.socketId) || typeof live.nonce !== 'string' || !/^[0-9a-f-]{36}$/.test(live.nonce) ||
      live.extensionId !== packaged.extensionId || live.extensionVersion !== packaged.version || typeof live.fileAccess !== 'boolean' || typeof live.userScriptsAvailable !== 'boolean') deny();
  const cp = require('node:child_process');
  const birth = process.platform === 'win32'
    ? cp.execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop';$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$env:AGLIT_EXTENSION_PID);if(!$p){exit 1};[Console]::Out.Write($p.CreationDate.ToUniversalTime().ToString('o'))"],{env:{...process.env,AGLIT_EXTENSION_PID:String(runtime.pid)},encoding:'utf8',timeout:5000,maxBuffer:4096,windowsHide:true}).trim()
    : cp.execFileSync('/bin/ps',['-p',String(runtime.pid),'-o','lstart='],{env:{...process.env,LC_ALL:'C'},encoding:'utf8',timeout:5000,maxBuffer:4096}).trim();
  if (!birth || evidence.runtimeBirthDigest !== sha(birth) || !read(file,16384,true).equals(bytes)) deny();
  return {...evidence,receiptSha256:sha(bytes)};
}
module.exports = { prepare, inspectManagedExtensionNative };
