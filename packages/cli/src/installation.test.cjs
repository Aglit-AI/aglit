const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

test('Mac Launch Services returns the original-user app PID, not open or another profile', () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-launch-')));
  try {
    const root = path.join(home, 'Library/Application Support/Aglit Computer Use');
    const profile = path.join(root, 'profile');
    const executable = path.join(root, 'runtimes/fixture/Aglit AI.app/Contents/MacOS/Aglit AI');
    fs.mkdirSync(profile, {recursive:true, mode:0o700}); fs.chmodSync(root, 0o700);
    fs.mkdirSync(path.dirname(executable), {recursive:true}); fs.writeFileSync(executable, 'fixture');
    fs.writeFileSync(path.join(root, 'installation.json'), JSON.stringify({kind:'aglit-computer-use-installation-v1', root, profile, executable, sha256:'a'.repeat(64)}));
    fs.writeFileSync(path.join(root,'runtime-ports.json'),JSON.stringify([49127,49128,49129,49130,49131]),{mode:0o600});
    let inventory = 0;
    const native = (program) => {
      if (program === '/bin/ps') {
        inventory++;
        return `12 999 ${executable} --computer-use\n13 501 /another/Aglit AI\n14 ${process.getuid()} ${executable} --type=utility\n15 ${process.getuid()} ${executable}\n` + (inventory > 1 ? `42 ${process.getuid()} ${executable} --computer-use\n` : '');
      }
      return '';
    };
    const module = {exports:{}};
    const context = {module, exports:module.exports, Buffer, console, process:{platform:'darwin',env:{PATH:'/usr/bin'},getuid:()=>process.getuid()},
      require(name) {
        if (name === 'node:os') return {...os,homedir:()=>home};
        if (name === 'node:child_process') return {...require(name),execFileSync:native};
        return require(name);
      }};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'installation.cjs'),'utf8'),context);
    assert.equal(module.exports.start().pid,42);
    assert.equal(inventory,2);
  } finally { fs.rmSync(home,{recursive:true,force:true}); }
});

test('real loopback admission persists a separate port set and the runtime reconstructs it',async()=>{
 const net=require('node:net'),cp=require('node:child_process');
 const occupied=net.createServer();await new Promise((resolve,reject)=>{occupied.once('error',e=>e.code==='EADDRINUSE'?resolve():reject(e));occupied.listen(49117,'127.0.0.1',resolve);});
 const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'aglit-ports-'))),root=path.join(home,'Library/Application Support/Aglit Computer Use');fs.mkdirSync(root,{recursive:true,mode:0o700});
 try{
  const module={exports:{}},scope={module,exports:module.exports,process,Buffer,console,require(name){if(name==='node:os')return {...os,homedir:()=>home};return require(name);}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'installation.cjs'),'utf8'),scope);
  const ports=module.exports.runtimePorts();assert.equal(ports.length,5);assert.notEqual(ports[0],49117);assert.deepEqual(module.exports.runtimePorts(),ports);
  const executable=path.join(root,'runtime/Aglit AI.app/Contents/MacOS/Aglit AI');fs.mkdirSync(path.dirname(executable),{recursive:true});fs.writeFileSync(executable,'fixture');
  fs.writeFileSync(path.join(root,'installation.json'),JSON.stringify({kind:'aglit-computer-use-installation-v1',root,profile:path.join(root,'profile'),executable}));
  const runtimeProcess={platform:'darwin',argv:[executable,'--computer-use'],execPath:executable,env:{},getuid:()=>process.getuid()};
  const code=require('esbuild').transformSync(fs.readFileSync(path.resolve(__dirname,'../../desktop-app/electron/computer-use-environment.ts'),'utf8'),{loader:'ts',format:'cjs'}).code;
  vm.runInNewContext(code,{process:runtimeProcess,require(name){if(name==='node:os')return {...os,homedir:()=>home};if(name.endsWith('computer-use-development.cjs'))return {readComputerUseDevelopment:()=>null};return require(name);}});
  assert.equal(runtimeProcess.env.REMOTE_ACCESS_SERVER_PORT,String(ports[1]));assert.equal(runtimeProcess.env.SERVER_PORT,String(ports[0]));
  fs.chmodSync(path.join(root,'runtime-ports.json'),0o644);assert.throws(()=>module.exports.runtimePorts(),/Private runtime ports/);
 }finally{if(occupied.listening)await new Promise(resolve=>occupied.close(resolve));fs.rmSync(home,{recursive:true,force:true});}
});
