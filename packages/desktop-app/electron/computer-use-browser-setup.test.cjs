const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

test('Mac setup uses the verified Chrome bundle and stops before registration when absent', async () => {
  const source=fs.readFileSync(path.join(__dirname,'computer-use-browser-setup.ts'),'utf8');
  const output=ts.transpileModule(source,{compilerOptions:{
    target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true,
  }}).outputText;
  for(const missing of [false,true]){
    const result={exports:{}},opened=[],registered=[];
    const bundle='/Users/browser-owner/Applications/Google Chrome.app';
    const load=name=>{
      if(name==='node:fs')return {existsSync:()=>true};
      if(name==='node:child_process')return {execFile:(program,args,_options,callback)=>{
        opened.push({program,args});callback(null,'','');
      }};
      if(name.endsWith('/browser-extension-runtime'))return {browserExtensionRuntime:()=>({
        resources:'/extension',scoped:true,prepare:()=>({extensionId:'scoped',version:'1',path:'/prepared'}),
        host:{register:userData=>registered.push(userData),resolveMacChromeBundle:()=>{
          if(missing)throw Error('Install Google Chrome before browser setup.');
          return bundle;
        }},
      })};
      if(name.endsWith('/path-manager'))return {PathManager:{getUserDataPath:()=>'/original-profile'}};
      return require(name);
    };
    vm.runInNewContext(output,{exports:result.exports,module:result,require:load,process:{platform:'darwin',env:{}}});
    if(missing){
      await assert.rejects(result.exports.setupComputerUseBrowser(),/Install Google Chrome/);
      assert.equal(registered.length,0);
      assert.equal(opened.length,0);
    }else{
      const prepared=await result.exports.setupComputerUseBrowser();
      assert.equal(prepared.extensionId,'scoped');
      assert.deepEqual(registered,['/original-profile']);
      assert.equal(opened[0].program,'/usr/bin/open');
      assert.equal(JSON.stringify(opened[0].args),JSON.stringify(['-a',bundle,'chrome://extensions']));
    }
  }
});

test('browser status isolates a stalled copy inspection and shares concurrent requests', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-browser-status-'));
  const hostFile = path.join(directory, 'browser-host.cjs');
  const starts = path.join(directory, 'starts');
  const source = fs.readFileSync(path.join(__dirname, 'computer-use-browser-setup.ts'), 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true,
  }}).outputText;
  let connectionChecks = 0;
  const result = { exports: {} };
  const load = name => {
    if (name.endsWith('/browser-extension-runtime')) return { browserExtensionRuntime: () => ({
      resources: directory, host: { resolveConnection: async () => { connectionChecks++; } },
    }) };
    if (name.endsWith('/path-manager')) return { PathManager: {
      getUserDataPath: () => directory, getNodeExecutablePath: () => process.execPath,
    } };
    return require(name);
  };
  vm.runInNewContext(output, { exports: result.exports, module: result, require: load, process });
  const inspect = result.exports.getComputerUseBrowserStatus;
  const ready = "exports.inspect=()=>({installed:true,enabled:true,id:'checked-copy',version:'1'});";
  try {
    fs.writeFileSync(hostFile, ready);
    const first = await inspect();
    assert.equal(first.installed, true);
    assert.equal(first.connected, true);
    assert.equal(first.extensionId, 'checked-copy');
    assert.equal(connectionChecks, 1);

    fs.writeFileSync(hostFile, `exports.inspect=()=>{require('fs').appendFileSync(${JSON.stringify(starts)},'start\\n');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);};`);
    let heartbeats = 0;
    const timer = setInterval(() => { heartbeats++; }, 10);
    const started = Date.now();
    const [left, right] = await Promise.all([inspect(), inspect()]);
    clearInterval(timer);
    assert.equal(left.detectionAvailable, false);
    assert.equal(right.detectionAvailable, false);
    assert.equal(left.installed, false);
    assert.ok(heartbeats > 5, 'main thread must keep serving work while inspection stalls');
    assert.ok(Date.now() - started < 5000, 'stalled inspection must be bounded');
    assert.equal(fs.readFileSync(starts, 'utf8'), 'start\n', 'concurrent callers share one helper');
    assert.equal(connectionChecks, 1, 'unverified copies cannot establish a connection');

    fs.writeFileSync(hostFile, ready);
    assert.equal((await inspect()).connected, true, 'a later status request can recover');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
