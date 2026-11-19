const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const {socketRoot}=require('./open-browser-use-native-host.cjs');

test('connection resolution retains the verified original browser PID on every platform',async()=>{
  const vm=require('node:vm');
  const source=fs.readFileSync(path.join(__dirname,'open-browser-use-native-host.cjs'),'utf8');
  for(const platform of ['darwin','linux','win32']){
    const browserPid=55589,profile='/profile',root=profile+'/open-browser-use';
    const appId=platform==='linux'?'google-chrome':'com.google.Chrome';
    const record={version:1,nativeHost:'ai.aglit.browser_use',pid:123,browserPid,
      socketPath:platform==='win32'?'pipe':root+'/123456789abc.sock',token:'a'.repeat(64),
      extensionId:'a'.repeat(32),profile:'Default',extensionVersion:'1',
      browser:{appId,appName:'Google Chrome',pid:999}};
    const contents=JSON.stringify(record);
    const stat={uid:501,mode:0o700,nlink:1,ino:1,dev:1,size:contents.length,
      isDirectory:()=>true,isFile:()=>true,isSocket:()=>true,isSymbolicLink:()=>false};
    const fakeFs={realpathSync:p=>p,lstatSync:()=>stat,openSync:()=>1,
      fstatSync:()=>stat,readFileSync:()=>contents,closeSync:()=>{},constants:{O_RDONLY:0}};
    const sandbox={module:{exports:{}},process:{platform,getuid:()=>501,kill:()=>{}},Buffer,
      require:name=>name==='node:fs'?fakeFs:name==='node:child_process'?{
        execFileSync:(_command,args)=>args.includes('uid=')?'501':platform==='darwin'
          ?'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome':'/usr/bin/google-chrome',
      }:name==='./browser-host.cjs'?{inspect:()=>({installed:true,enabled:true,id:record.extensionId,profile:record.profile,version:'1'})}
        :name==='./open-browser-use-windows.cjs'?{windowsCall:action=>action==='browser-parent'?{appId,pid:browserPid}:undefined}:require(name)};
    vm.runInNewContext(source,sandbox);
    const resolved=await sandbox.module.exports.resolveConnection(profile);
    assert.equal(resolved.browser.pid,browserPid,platform);
    assert.equal(resolved.browser.appId,appId,platform);
  }
});

test('long scoped profile paths use isolated private sockets within the native limit',{skip:process.platform==='win32'},async()=>{
  const fixture=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-browser-path-'));
  const profile=path.join(fixture,'Library/Application Support/Aglit Computer Use (Staging)/Aglit AI (Staging)');
  const other=path.join(fixture,'Library/Application Support/Aglit Computer Use (Dev)/Aglit AI (Dev)');
  fs.mkdirSync(profile,{recursive:true});
  fs.mkdirSync(other,{recursive:true});
  const root=socketRoot(profile);
  const socket=path.join(root,'123456789abc.sock');
  try {
    assert.notEqual(root,socketRoot(other));
    assert.equal(socketRoot(profile),root);
    assert.ok(Buffer.byteLength(socket)<=100);
    fs.mkdirSync(root,{mode:0o700});
    const server=net.createServer(client=>client.end('connected'));
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(socket,resolve)});
    try {
      const result=await new Promise((resolve,reject)=>{
        const client=net.createConnection(socket); let value='';
        client.setEncoding('utf8');
        client.on('data',chunk=>value+=chunk);
        client.once('end',()=>resolve(value));
        client.once('error',reject);
      });
      assert.equal(result,'connected');
      assert.equal(fs.statSync(root).mode & 0o777,0o700);
    } finally {await new Promise(resolve=>server.close(resolve));}
  } finally {
    fs.rmSync(root,{recursive:true,force:true});
    fs.rmSync(fixture,{recursive:true,force:true});
  }
});
