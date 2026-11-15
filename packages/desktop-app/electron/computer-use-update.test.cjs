const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const esbuild = require('esbuild');

test('native updater requests one restart during active work and validates candidate continuity', async () => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-native-update-'));
  try {
    const module={exports:{}}; const timers=[];
    const code=esbuild.transformSync(fs.readFileSync(path.join(__dirname,'computer-use-update.ts'),'utf8'),{loader:'ts',format:'cjs'}).code;
    const isolatedRequire=id=>id==='../api/src/services/devices/folder-sync-service'
      ? {activeFolderSyncTransfers:()=>1,pauseFolderSyncForUpdate:()=>{}} : require(id);
    vm.runInNewContext(code,{module,exports:module.exports,require:isolatedRequire,process,setTimeout:fn=>timers.push(fn)});
    const installation={executable:'/fixture/Aglit AI',sha256:'a'.repeat(64),sourceCommit:'b'.repeat(40),version:'5.0.1'};
    const current={running:true,pid:42,version:'5.0.1',deviceId:'original-device',email:'owner@example.test',enabled:true,provider:'codex'};
    const hold={kind:'aglit-computer-use-update-activation-v1',root,profile:path.join(root,'profile'),...installation,
      deviceId:current.deviceId,email:current.email,enabled:true,provider:'codex'};
    const file=path.join(root,'update-activation.json');
    const save=()=>fs.writeFileSync(file,JSON.stringify(hold),{mode:0o600}); save();
    let busy=1,quit=0,checkpoints=0;
    const control=module.exports.createComputerUseUpdateControl({root,profile:hold.profile,installation,pid:42,status:async()=>current,
      drain:async()=>({activeProviderInvocations:busy,activeWebRtcSessions:0}),checkpointChats:()=>checkpoints++,quit:()=>quit++});
    assert.equal((await control('update-status')).busy,false);
    assert.equal((await control('update-status')).activeProviderInvocations,1);
    const prepared=await control('update-prepare');
    assert.equal(prepared.quitting,true);
    assert.equal(prepared.pid,42);
    assert.equal(timers.length,1); assert.equal(quit,0);
    current.deviceId='another-device'; await assert.rejects(control('update-accept'),/continuity/); assert.ok(fs.existsSync(file));
    current.deviceId=hold.deviceId; hold.sourceCommit='c'.repeat(40);save();
    await assert.rejects(control('update-accept'),/continuity/);assert.ok(fs.existsSync(file));
    hold.sourceCommit=installation.sourceCommit;save();
    assert.equal((await control('update-accept')).accepted,true); assert.equal(fs.existsSync(file),false);
    assert.equal((await control('update-accept')).pid,42);
    current.deviceId='changed-after-accept';await assert.rejects(control('update-accept'),/continuity/);current.deviceId=hold.deviceId;
    for (const active of [0,1,12]) {
      busy=active;
      const acknowledgement=await control('update-prepare');
      assert.equal(acknowledgement.quitting,true);
      assert.equal(timers.length,1); assert.equal(quit,0);
    }
    assert.equal(checkpoints,1);
    timers[0]();
    assert.equal(checkpoints,2);
    assert.equal(quit,1);
    const dispatcher=esbuild.transformSync(fs.readFileSync(path.join(__dirname,'../api/src/services/sdk/computer-use-control.ts'),'utf8'),{loader:'ts',format:'cjs'}).code;
    const dispatchModule={exports:{}};const nativeProcess={argv:['node','fixture','--computer-use'],env:{}};
    vm.runInNewContext(dispatcher,{module:dispatchModule,exports:dispatchModule.exports,require,process:nativeProcess});
    dispatchModule.exports.registerComputerUseNativeControl(input=>control(input.action));
    dispatchModule.exports.registerComputerUseAccessControl(async()=>{});
    assert.equal((await dispatchModule.exports.executeComputerUseControl({method:'POST',path:'/computer-use/control',body:{action:'update-status'}})).supported,true);
    nativeProcess.argv=['node','fixture'];
    await assert.rejects(dispatchModule.exports.executeComputerUseControl({method:'POST',path:'/computer-use/control',body:{action:'update-status'}}),/not an initialized/);
    nativeProcess.argv.push('--computer-use');
    for(const action of ['update-status','update-prepare','update-accept']) {
      assert.equal(dispatchModule.exports.validateComputerUseInput({action}).action,action);
      assert.throws(()=>dispatchModule.exports.validateComputerUseInput({action,deviceId:'claimed'}),/Unknown/);
    }
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test('stalled model discovery does not block setup or interleave desktop mutations', {timeout: 3000}, async () => {
  const dispatcher = esbuild.transformSync(
    fs.readFileSync(path.join(__dirname, '../api/src/services/sdk/computer-use-control.ts'), 'utf8'),
    { loader: 'ts', format: 'cjs' },
  ).code;
  const dispatchModule = { exports: {} };
  vm.runInNewContext(dispatcher, {
    module: dispatchModule,
    exports: dispatchModule.exports,
    require,
    process: { argv: ['node', 'fixture', '--computer-use'], env: {} },
  });
  const { executeComputerUseControl, registerComputerUseNativeControl, registerComputerUseAccessControl } = dispatchModule.exports;
  const calls = [];
  let finishDiscovery, finishPermissions;
  const discovery = new Promise(resolve => { finishDiscovery = resolve; });
  const permissions = new Promise(resolve => { finishPermissions = resolve; });
  registerComputerUseAccessControl(async () => {});
  registerComputerUseNativeControl(async ({ action }) => {
    calls.push(action);
    if (action === 'models-list') return discovery;
    if (action === 'permissions') return permissions;
    return action;
  });
  const control = (action, fields = {}) => executeComputerUseControl({
    method: 'POST', path: '/computer-use/control', body: { action, ...fields },
  });

  const listing = control('models-list');
  assert.equal(await control('configure', { name: 'Fixture' }), 'configure');
  const granting = control('permissions');
  const opening = control('window', { mode: 'headed' });
  await Promise.resolve();
  assert.deepEqual(calls, ['models-list', 'configure', 'permissions']);
  finishPermissions('granted');
  assert.equal(await granting, 'granted');
  assert.equal(await opening, 'window');
  finishDiscovery('catalog');
  assert.equal(await listing, 'catalog');
});
