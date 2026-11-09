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


test('normal Staging launch forwards only its verified private HTTPS route', () => {
  const environments = require('./environment.cjs');
  const input = {
    AGLIT_PRIVATE_TAILSCALE_ORIGIN:'https://fixture.tail123.ts.net:9443/',
    AGLIT_DEV_TAILSCALE_ORIGIN:'https://dev.tail123.ts.net:9443',
    AGLIT_PUBLIC_API_URL:'https://foreign.example.invalid/api',
    AGLIT_PROVIDER_TOKEN:'do-not-forward',
    VITE_API_BASE_URL:'https://foreign.example.invalid/api',
  };
  function launch(name, variables) {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-staging-origin-')));
    try {
      const selected = environments.current(name);
      const root = path.join(home,'Library/Application Support',selected.rootName);
      const profile = path.join(root,selected.profileName);
      const executable = path.join(root,'runtime/Test.app/Contents/MacOS/Test');
      const resources = path.join(root,'runtime/Test.app/Contents/Resources');
      const metadata = path.join(resources,'app.asar.unpacked/dist-electron/desktop-app');
      const source = 'a'.repeat(40), version = '5.0.1';
      fs.mkdirSync(profile,{recursive:true,mode:0o700});
      fs.chmodSync(root,0o700);
      fs.mkdirSync(path.dirname(executable),{recursive:true});
      fs.writeFileSync(executable,'fixture');
      fs.mkdirSync(path.join(resources,'app'),{recursive:true});
      fs.writeFileSync(path.join(resources,'app/package.json'),JSON.stringify({aglitDesktopEnvironment:selected.identity??undefined}));
      fs.mkdirSync(metadata,{recursive:true});
      fs.writeFileSync(path.join(metadata,'build-info.json'),JSON.stringify({version,gitCommit:source,dirty:false,runtimeMinified:true,computerUseControlVersion:1,computerUseEnvironmentVersion:1}));
      fs.writeFileSync(path.join(root,'installation.json'),JSON.stringify({kind:'aglit-computer-use-installation-v1',environment:name,root,profile,executable,version,sourceCommit:source,sha256:'a'.repeat(64)}));
      if (name==='production') fs.writeFileSync(path.join(root,'runtime-ports.json'),JSON.stringify([49127,49128,49129,49130,49131]),{mode:0o600});
      const module = {exports:{}};
      const uid = process.getuid();
      let launch;
      vm.runInNewContext(fs.readFileSync(path.join(__dirname,'installation.cjs'),'utf8'), {
        module, exports:module.exports, Buffer, URL, console,
        process:{platform:'darwin',env:variables,getuid:()=>uid},
        require(specifier) {
          if (specifier==='node:os') return {...os,homedir:()=>home};
          if (specifier==='node:child_process') return {execFileSync(program,args,options) {
            if (program==='/usr/bin/open') launch={args,environment:options.env};
            if (program==='/bin/ps') return '42 '+uid+' '+executable+' --computer-use';
            return '';
          }};
          if (specifier==='./environment.cjs') return {...environments,current:()=>selected,assertDescriptor:value=>assert.deepEqual(value,selected.identity??undefined)};
          if (specifier==='./mini-computer-installation.cjs') return {current:()=>null};
          return require(specifier);
        },
      });
      assert.equal(module.exports.start().pid,42);
      return launch;
    } finally { fs.rmSync(home,{recursive:true,force:true}); }
  }
  const staging = launch('staging',input);
  assert.ok(staging.args.includes('AGLIT_PRIVATE_TAILSCALE_ORIGIN=https://fixture.tail123.ts.net:9443'));
  for (const key of ['AGLIT_DEV_TAILSCALE_ORIGIN','AGLIT_PUBLIC_API_URL','AGLIT_PROVIDER_TOKEN','VITE_API_BASE_URL'])
    assert.equal(staging.environment[key],undefined);
  assert.equal(launch('staging',{}).environment.AGLIT_PRIVATE_TAILSCALE_ORIGIN,undefined);
  assert.equal(launch('production',input).environment.AGLIT_PRIVATE_TAILSCALE_ORIGIN,undefined);
  for (const invalid of ['http://fixture.tail123.ts.net:9443','https://fixture.example.invalid','https://allen@aglit.ai','https://fixture.tail123.ts.net/path','https://fixture.tail123.ts.net/?q=1'])
    assert.throws(()=>launch('staging',{AGLIT_PRIVATE_TAILSCALE_ORIGIN:invalid}),/exact HTTPS Tailscale origin/);
});


test('automatic worker retains the same validated Staging route without retaining secret env', () => {
  const source = fs.readFileSync(path.join(__dirname,'updates.cjs'),'utf8');
  const body = source.slice(source.indexOf('function ensureWorker('),source.indexOf('module.exports ='));
  function worker(name, origin) {
    let launch;
    vm.runInNewContext(body+'\nensureWorker(42);', {
      fs:{existsSync:()=>false,openSync:()=>3,closeSync(){}}, path,
      process:{execPath:process.execPath,env:{AGLIT_PRIVATE_TAILSCALE_ORIGIN:origin,AGLIT_PROVIDER_TOKEN:'do-not-forward',NODE_OPTIONS:'--inspect'}},
      installation:{root:'/staging-fixture',environment:{name},canonical(){}},
      initialize:()=>({automatic:true,current:{directory:'/fixture-release'}}),packageDirectory:directory=>directory,
      require:specifier=>require(specifier),
      spawn(program,args,options) { launch={args,env:options.env};return {on(){},unref(){}}; },
    });
    return launch;
  }
  const origin = 'https://fixture.tail123.ts.net:9443';
  const staging = worker('staging',origin);
  assert.equal(staging.env.AGLIT_CLI_ENVIRONMENT,'staging');
  assert.equal(staging.env.AGLIT_PRIVATE_TAILSCALE_ORIGIN,origin);
  assert.equal(staging.env.AGLIT_PROVIDER_TOKEN,undefined);
  assert.equal(staging.env.NODE_OPTIONS,undefined);
  assert.equal(worker('production',origin).env.AGLIT_PRIVATE_TAILSCALE_ORIGIN,undefined);
  assert.equal(worker('staging',undefined).env.AGLIT_PRIVATE_TAILSCALE_ORIGIN,undefined);
  assert.throws(()=>worker('staging','http://fixture.tail123.ts.net'),/exact HTTPS Tailscale origin/);
});
