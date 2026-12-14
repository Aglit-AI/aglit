'use strict';
// Aglit-owned native messaging adapter for the pinned MIT Open Browser Use
// extension. The SDK uses upstream length-prefixed JSON-RPC unchanged after a
// private, host-only authentication handshake. This is not an HTTP endpoint.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const net = require('node:net'), crypto = require('node:crypto');
const {execFile, execFileSync} = require('node:child_process');
const runFile = require('node:util').promisify(execFile);
const HOST = 'ai.aglit.browser_use';
const {windowsCall}=require('./open-browser-use-windows.cjs');
const MAX_FRAME = 16 * 1024 * 1024;
function socketRoot(userData) {
  const root=path.join(fs.realpathSync(userData),'open-browser-use');
  if(process.platform==='win32' || Buffer.byteLength(path.join(root,'123456789abc.sock'))<=100)return root;
  // macOS's per-user temp path can itself exceed the Unix socket limit. Keep
  // the connection record in its original profile and use a private, verified
  // short directory for only the socket. The canonical profile binds its name.
  const temporary=fs.realpathSync(process.platform==='darwin'?'/tmp':os.tmpdir());
  const digest=crypto.createHash('sha256').update(fs.realpathSync(userData)+'\0'+HOST).digest('hex').slice(0,24);
  const short=path.join(temporary,'aglit-bu-'+process.getuid()+'-'+digest);
  if(Buffer.byteLength(path.join(short,'123456789abc.sock'))>100)throw Error('Private browser socket path exceeds native platform limit');
  return short;
}
function privateDirectory(root) {
  fs.lstatSync(root);
  if(process.platform==='win32')return windowsCall('verify-directory',root);
  const stat=fs.lstatSync(root);
  if(!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(root)!==root ||
    process.platform!=='win32' && (stat.uid!==process.getuid() || (stat.mode & 0o077)))
    throw Error('Private original browser transport directory required');
}
function privateRead(file,parseJson=true) {
  const before=fs.lstatSync(file);
  if(process.platform==='win32')windowsCall('verify-file',file);
  if(!before.isFile() || before.isSymbolicLink() || before.nlink!==1 || before.size>16384 ||
    process.platform!=='win32' && (before.uid!==process.getuid() || (before.mode & 0o077)))
    throw Error('Private browser transport record required');
  const fd=fs.openSync(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW||0));
  try {
    const current=fs.fstatSync(fd);
    if(current.ino!==before.ino || current.dev!==before.dev || current.size!==before.size) throw Error('Browser transport changed');
    const text=fs.readFileSync(fd,'utf8');
    return parseJson ? JSON.parse(text) : text;
  }finally{fs.closeSync(fd);}
}
function frame(message) {
  const data=Buffer.from(JSON.stringify(message)), header=Buffer.alloc(4);
  if(data.length>MAX_FRAME) throw Error('Native browser message too large');
  os.endianness()==='LE'?header.writeUInt32LE(data.length):header.writeUInt32BE(data.length);
  return Buffer.concat([header,data]);
}
function frames(stream, receive, fail) {
  let buffer=Buffer.alloc(0);
  stream.on('data',chunk=>{
    try {
      buffer=Buffer.concat([buffer,chunk]);
      while(buffer.length>=4){
        const size=os.endianness()==='LE'?buffer.readUInt32LE():buffer.readUInt32BE();
        if(!size || size>MAX_FRAME) throw Error('Invalid native browser frame');
        if(buffer.length<4+size) return;
        const message=JSON.parse(buffer.subarray(4,4+size).toString('utf8'));
        buffer=buffer.subarray(4+size);receive(message);
      }
    }catch(error){fail(error);}
  });
  stream.on('error',fail);
}
const MAC_CHROME_REQUIREMENT='=anchor apple generic and identifier "com.google.Chrome" and certificate leaf[subject.OU] = "EQHXZ8M8AV"';
function isMacChromePath(executable) {
  const suffix='Google Chrome.app/Contents/MacOS/Google Chrome';
  if(![path.join('/Applications',suffix),path.join(os.homedir(),'Applications',suffix)].includes(executable))
    return false;
  // Chrome supports both system-wide and per-user installation. A pathname
  // alone must not let a replacement executable become the original browser.
  return fs.realpathSync(executable)===executable;
}
// The same checks as isMacChrome without blocking the caller's event loop:
// the app resolves a connection on its main thread for every browser action.
async function isMacChromeAsync(executable) {
  if(!isMacChromePath(executable))return false;
  await runFile('/usr/bin/codesign',['--verify','--strict=symlinks','-R',MAC_CHROME_REQUIREMENT,executable],{timeout:3000});
  return true;
}
function isMacChrome(executable) {
  if(!isMacChromePath(executable))return false;
  // Finder metadata is outside the signature. Keep seal, symlink and signer checks.
  execFileSync('/usr/bin/codesign',['--verify','--strict=symlinks','-R',MAC_CHROME_REQUIREMENT,executable],{stdio:'pipe',timeout:3000});
  return true;
}
function resolveMacChromeBundle() {
  if(process.platform!=='darwin')throw Error('Mac Chrome resolution requires macOS');
  for(const base of ['/Applications',path.join(os.homedir(),'Applications')]){
    const bundle=path.join(base,'Google Chrome.app');
    const executable=path.join(bundle,'Contents/MacOS/Google Chrome');
    if(!fs.existsSync(executable))continue;
    if(!isMacChrome(executable))throw Error('Canonical signed Google Chrome installation required');
    return bundle;
  }
  throw Error('Install Google Chrome before browser setup.');
}
function browserParent() {
  if(process.platform==='win32') {
    return windowsCall('browser-parent',process.ppid);
  }
  let pid=process.ppid;
  for(let depth=0;depth<4 && pid>1;depth++){
    const uid=Number(execFileSync('/bin/ps',['-p',String(pid),'-o','uid='],{encoding:'utf8',timeout:1500}).trim());
    if(uid!==process.getuid())throw Error('Original browser OS user changed');
    const command=execFileSync('/bin/ps',['-p',String(pid),'-o','comm='],{encoding:'utf8',timeout:1500}).trim();
    if(process.platform==='darwin' && isMacChrome(command))
      return {pid,appId:'com.google.Chrome',appName:'Google Chrome'};
    if(process.platform==='linux' && /\/(?:google-chrome|chrome)$/.test(command))
      return {pid,appId:'google-chrome',appName:'Google Chrome'};
    if(!/\/(?:sh|bash|zsh)$/.test(command)) break;
    pid=Number(execFileSync('/bin/ps',['-p',String(pid),'-o','ppid='],{encoding:'utf8',timeout:1500}).trim());
  }
  throw Error('Original native Google Chrome parent could not be verified');
}
function processExists(pid) {
  if(!Number.isSafeInteger(pid) || pid<=0) throw Error('Invalid browser transport process');
  try{process.kill(pid,0);return true;}
  catch(error){if(error.code==='ESRCH')return false;throw error;}
}
function canReplaceRegistration(existing, extensionId, parent, transportRoot) {
  if(!processExists(existing.pid))return true;
  if(existing.version!==1 || existing.nativeHost!==HOST || existing.extensionId!==extensionId ||
    existing.browser?.appId!==parent.appId)return false;
  if(!processExists(existing.browserPid))return true;
  if(process.platform==='win32' || typeof existing.socketPath!=='string' ||
    path.dirname(existing.socketPath)!==transportRoot ||
    !/^[a-f0-9]{12}\.sock$/.test(path.basename(existing.socketPath)))return false;
  try{fs.lstatSync(existing.socketPath);return false;}
  catch(error){if(error.code==='ENOENT')return true;throw error;}
}
function reconnectHint() {
  const environment = process.env.AGLIT_DESKTOP_ENVIRONMENT;
  const cli = ['dev', 'staging'].includes(environment) ? 'aglit-' + environment : 'aglit';
  return 'Check ' + cli + ' browser status on the affected computer, inside the guest for a VM. ' +
    'If installation cannot be detected, inspect the original Chrome profile. ' +
    'If the extension is missing, disabled, or its native connection is unavailable, run ' +
    cli + ' browser setup there. If already enabled, open the Aglit extension in that profile. ' +
    'If the managed guest CLI does not offer browser setup, run aglit vm VM_ID init on its original host. ' +
    'Use available desktop control for setup. Preserve open work and follow approval prompts. ' +
    'Once status shows connected, retry a read-only browser action.';
}
async function resolveConnection(userData) {
  const root=path.join(fs.realpathSync(userData),'open-browser-use');
  let value;
  try { privateDirectory(root); value=privateRead(path.join(root,'connection.json')); }
  catch(error) {
    if(error.code==='ENOENT') throw Error('Aglit browser extension is not connected. ' + reconnectHint());
    throw error;
  }
  if(value.version!==1 || value.nativeHost!==HOST || !Number.isSafeInteger(value.pid) || value.pid<=0 ||
    !Number.isSafeInteger(value.browserPid) || value.browserPid<=0 || typeof value.socketPath!=='string' || typeof value.token!=='string' || !/^[a-f0-9]{64}$/.test(value.token) ||
    !/^[a-p]{32}$/.test(value.extensionId) || !value.browser ||
    typeof value.browser.appId!=='string' || !value.browser.appId ||
    value.browser.appName!=='Google Chrome')
    throw Error('Original native browser connection is unavailable');
  // Chrome itself only launches this host for registered extension origins, so
  // the host never reads Chrome's profile (macOS gates that behind a consent).
  if(!processExists(value.pid) || !processExists(value.browserPid))
    throw Error('Aglit browser registration is stale. ' + reconnectHint());
  if(process.platform==='win32') {
    windowsCall('verify-pipe',value.socketPath);
    const browser=windowsCall('browser-parent',value.browserPid);
    if(browser.appId!==value.browser.appId || browser.pid!==value.browserPid)throw Error('Original browser identity changed');
    return {socketPath:value.socketPath,token:value.token,extensionId:value.extensionId,browser:{...value.browser,pid:value.browserPid}};
  }
  const ps=async field=>(await runFile('/bin/ps',['-p',String(value.browserPid),'-o',field],{encoding:'utf8',timeout:1500})).stdout.trim();
  const browserUid=Number(await ps('uid='));
  if(browserUid!==process.getuid())throw Error('Original browser OS user changed');
  const executable=await ps('comm=');
  if(process.platform==='darwin' && (value.browser.appId!=='com.google.Chrome' ||
      !(await isMacChromeAsync(executable))) ||
    process.platform==='linux' && (value.browser.appId!=='google-chrome' || !/\/(?:google-chrome|chrome)$/.test(executable)))
    throw Error('Original native browser identity changed');
  const transportRoot=socketRoot(userData);
  privateDirectory(transportRoot);
  if(path.dirname(value.socketPath)!==transportRoot) throw Error('Original private browser socket required');
  const stat=fs.lstatSync(value.socketPath);
  if(!stat.isSocket() || stat.isSymbolicLink() || stat.uid!==process.getuid() || (stat.mode&0o077))
    throw Error('Original private browser socket is unavailable');
  return {socketPath:value.socketPath,token:value.token,extensionId:value.extensionId,browser:{...value.browser,pid:value.browserPid}};
}
// Chrome can outlive several Desktop updates. Once the registered launcher
// moves, let Chrome reconnect through it instead of pinning a retired app.
// Never interrupt a browser client or run the launcher ourselves.
function watchMacLauncher(root,userData,extensionId,clients) {
  if(process.platform!=='darwin')return;
  const wrapper=path.join(root,'native-host');
  const quote=value=>"'"+value.replace(/'/g,"'\"'\"'")+"'";
  const suffix="/open-browser-use-native-host.cjs' "+quote(userData)+' '+quote(extensionId)+' "$@"\n';
  const read=()=>privateRead(wrapper,false);
  let timer, changed=false;
  function checkWhenIdle(){
    if(!changed || clients.size)return;
    clearTimeout(timer);
    timer=setTimeout(()=>{
      if(clients.size)return;
      if(process.stdout.writableLength){process.stdout.once('drain',checkWhenIdle);return;}
      try{
        const next=read();
        if(next.startsWith('#!/bin/sh\nexport ELECTRON_RUN_AS_NODE=1\nexec ') &&
           next.endsWith(suffix) && !next.includes(quote(__filename)))process.exit(0);
      }catch{/* Keep serving if a registration is missing or in transition. */}
    },2000);
    timer.unref();
  }
  try{
    // Only follow the same profile and extension that started this process.
    const original=read();
    if(!original.includes(quote(__filename)) || !original.endsWith(suffix))return;
    const watcher=fs.watch(root,{persistent:false},(_,name)=>{
      if(name && name!=='native-host')return;
      changed=true;
      checkWhenIdle();
    });
    watcher.on('error',()=>watcher.close());
    return checkWhenIdle;
  }catch{/* Launcher observation is optional. */}
}
async function main() {
  const userData=process.argv[2], expectedExtensionId=process.argv[3];
  const origin=process.argv.slice(4).find(arg=>/^chrome-extension:\/\/[a-p]{32}\/$/.test(arg));
  if(!path.isAbsolute(userData||'') || !/^[a-p]{32}$/.test(expectedExtensionId||'') ||
     origin!==`chrome-extension://${expectedExtensionId}/`) throw Error('Registered Aglit extension origin required');
  const parent=browserParent();
  const root=path.join(fs.realpathSync(userData),'open-browser-use');
  fs.mkdirSync(root,{recursive:true,mode:0o700});privateDirectory(root);
  const transportRoot=socketRoot(userData);
  fs.mkdirSync(transportRoot,{recursive:true,mode:0o700});privateDirectory(transportRoot);
  const socketPath=process.platform==='win32' ? '\\\\.\\pipe\\aglit-browser-'+crypto.randomBytes(16).toString('hex') :
    path.join(transportRoot,crypto.randomBytes(6).toString('hex')+'.sock');
  if(process.platform!=='win32' && Buffer.byteLength(socketPath)>100) throw Error('Private browser socket path exceeds native platform limit');
  const token=crypto.randomBytes(32).toString('hex'), connectionPath=path.join(root,'connection.json');
  let current, sequence=0;
  const pending=new Map(), sessions=new Map(), clients=new Set();
  const checkLauncher=watchMacLauncher(root,userData,expectedExtensionId,clients);
  const server=net.createServer(socket=>{
    if(clients.size>=16)return socket.destroy();
    clients.add(socket);
    let authenticated=false;
    const authTimer=setTimeout(()=>socket.destroy(),3000);authTimer.unref();
    frames(socket,message=>{
      if(!message || message.jsonrpc!=='2.0' || typeof message.method!=='string' ||
         typeof message.id!=='string' || message.id.length>100) return socket.destroy();
      if(!authenticated){
        const received=message.params?.token;
        if(message.method!=='aglit.authenticate' || typeof received!=='string' ||
           received.length!==token.length || !crypto.timingSafeEqual(Buffer.from(received),Buffer.from(token)))
          return socket.destroy();
        authenticated=true;clearTimeout(authTimer);
        socket.write(frame({jsonrpc:'2.0',id:message.id,result:{authenticated:true}}));return;
      }
      // SDK requests are multiplexed, but a native session identifier belongs to
      // one authenticated socket for its lifetime.
      const session=message.params?.session_id, turn=message.params?.turn_id;
      if(typeof session!=='string' || !session || typeof turn!=='string' || !turn ||
         message.method.startsWith('aglit.')) return socket.destroy();
      const owner=sessions.get(session);
      if(owner && owner!==socket) return socket.destroy();
      if(!sessions.has(session) && sessions.size>=1024 || pending.size>=256)return socket.destroy();
      sessions.set(session,socket);
      const id=String(++sequence); pending.set(id,{socket,id:message.id,session});
      if(!process.stdout.write(frame({...message,id}))) socket.pause();
    },()=>socket.destroy());
    socket.on('close',()=>{
      clearTimeout(authTimer);clients.delete(socket);
      for(const [session,owner] of sessions){
        if(owner!==socket)continue;
        sessions.delete(session);
        // This fixed lifecycle request only releases this socket's existing
        // claims; it cannot navigate, type, close tabs or grant new authority.
        try{process.stdout.write(frame({jsonrpc:'2.0',id:'cleanup-'+(++sequence),method:'releaseSession',
          params:{session_id:session,turn_id:session}}));}catch{}
      }
      for(const [id,request] of pending)if(request.socket===socket)pending.delete(id);
      if(!clients.size)checkLauncher?.();
    });
    socket.on('error',()=>{});
  });
  process.stdout.on('drain',()=>{for(const entry of pending.values())entry.socket.resume();});
  const cleanup=()=>{
    try{if(current && privateRead(connectionPath).pid===process.pid)fs.unlinkSync(connectionPath);}catch{}
    server.close();try{fs.unlinkSync(socketPath);}catch{}
  };
  process.on('exit',cleanup);
  process.on('SIGTERM',()=>process.exit(0));
  process.stdin.on('end',()=>process.exit(0));
  frames(process.stdin,message=>{
    if(message.id!==undefined){
      const request=pending.get(String(message.id));if(!request)return;pending.delete(String(message.id));
      if(!request.socket.destroyed && !request.socket.write(frame({...message,id:request.id}))) {
        // Bound native backpressure rather than buffering an unbounded stream.
        if(request.socket.writableLength>MAX_FRAME*2)request.socket.destroy();
      }
    } else if(typeof message.method==='string'){
      for(const socket of clients)if(!socket.destroyed && [...sessions.values()].includes(socket))socket.write(frame(message));
    }
  },()=>process.exit(1));
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(socketPath,resolve);});
  if(process.platform==='win32')windowsCall('protect-pipe',socketPath);else fs.chmodSync(socketPath,0o600);
  if(fs.existsSync(connectionPath) && !canReplaceRegistration(privateRead(connectionPath),expectedExtensionId,parent,transportRoot))
    throw Error('An original browser transport is already active');
  current={version:1,nativeHost:HOST,pid:process.pid,socketPath,token,extensionId:expectedExtensionId,
    browser:{appId:parent.appId,appName:parent.appName},browserPid:parent.pid};
  const temp=connectionPath+'.'+crypto.randomBytes(6).toString('hex');
  fs.writeFileSync(temp,JSON.stringify(current),{flag:'wx',mode:0o600});
  fs.renameSync(temp,connectionPath);
}
module.exports={resolveConnection,resolveMacChromeBundle,HOST,socketRoot};
if(require.main===module)main().catch(()=>{process.stderr.write('Aglit native browser transport unavailable.\n');process.exit(1);});
