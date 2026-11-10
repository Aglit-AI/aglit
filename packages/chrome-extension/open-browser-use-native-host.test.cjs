const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const {socketRoot}=require('./open-browser-use-native-host.cjs');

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
