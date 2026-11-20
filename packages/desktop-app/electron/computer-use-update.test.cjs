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
    let busy=1,quit=0,checkpoints=0,finishProviderExit;
    const providerExited = new Promise(resolve => { finishProviderExit=resolve; });
    const control=module.exports.createComputerUseUpdateControl({root,profile:hold.profile,installation,pid:42,status:async()=>current,
      drain:async()=>({activeProviderInvocations:busy,activeWebRtcSessions:0}),checkpointChats:()=>checkpoints++,
      stopProviders:async checkpoint=>{checkpoint();await providerExited;},quit:()=>quit++});
    assert.equal((await control('update-status')).restartOnUpdate,true);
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
    const retiring = timers[0]();
    assert.equal(checkpoints,2);
    assert.equal(quit,0);
    assert.equal((await control('update-prepare')).quitting,true);
    assert.equal(timers.length,1);
    finishProviderExit();
    await retiring;
    assert.equal(quit,1);
    const incomplete = module.exports.createComputerUseUpdateControl({root,profile:hold.profile,installation,pid:42,
      status:async()=>current,drain:async()=>({activeProviderInvocations:busy,activeWebRtcSessions:0}),
      checkpointChats:()=>assert.fail('Restart hooks are incomplete'),quit:()=>assert.fail('Should defer')});
    assert.equal((await incomplete('update-status')).restartOnUpdate,false);
    assert.equal((await incomplete('update-prepare')).activation,'next-launch');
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


test('provider retirement checkpoints and waits for the owned child to close', async () => {
  const { spawn } = require('node:child_process');
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const exit = new Promise(resolve => child.once('close', resolve));
  try {
    const managerModule = { exports: {} };
    const calls = [];
    const code = esbuild.transformSync(fs.readFileSync(path.join(__dirname,
      '../api/src/services/provider/provider-process-manager-service.ts'), 'utf8'), {
        loader:'ts', format:'cjs', supported:{'dynamic-import':false},
        tsconfigRaw:{compilerOptions:{experimentalDecorators:true}},
      }).code;
    const imports = {
      'node:fs': { ...fs, watch: (_directory, listener) => {
        activationChanged = listener; return { on() {}, close() {} };
      } },
      tsyringe: { singleton: () => value => value },
      '@aglit-ai/runtime-api/provider/codex-history-custody': { reserveCodexHistoryHomeForLaunch: async () => () => {} },
      './codex-native-hooks': { createCodexNativeGuard: () => ({}) },
      '../../utils/path-manager': { PathManager: { getNodeExecutablePath: () => process.execPath } },
      '../../utils/subprocess': { buildPathEnv: () => '' },
      './codex-runtime-tools': { createCodexRuntimeTools: async () => ({}) },
      './codex-native-invocation': { spawnCodexNativeInvocation: options => {
        child.once('close', options.onNativeClosed);
        return { kill: signal => { calls.push(signal); child.kill(signal); } };
      } },
    };
    vm.runInNewContext(code, {
      module:managerModule, exports:managerModule.exports, process, Promise, setTimeout, clearTimeout,
      require: name => imports[name] ?? require(name),
    });
    const manager = new managerModule.exports.ProviderProcessManagerService();
    const request = { provider:'codex', env:{CODEX_HOME:os.tmpdir()}, codexNative:{ employeeId:'employee', sessionId:'chat' } };
    await manager.spawnInvocation(request);
    await assert.rejects(manager.stopForDesktopUpdate(() => { throw Error('checkpoint failed'); }), /checkpoint failed/);
    assert.deepEqual(calls, []);
    const retired = manager.stopForDesktopUpdate(() => calls.push('checkpoint'));
    await assert.rejects(manager.spawnInvocation(request), /closing provider/);
    await retired;
    assert.equal(await exit, null);
    assert.equal(child.signalCode, 'SIGKILL');
    assert.deepEqual(calls, ['checkpoint', 'SIGKILL']);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exit;
  }
});


test('Codex recovery waits for activation and skips only chats still owned by a task run', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-restart-recovery-'));
  try {
    const profile = path.join(root, 'profile');
    fs.mkdirSync(profile);
    const hold = path.join(root, 'update-activation.json');
    fs.writeFileSync(hold, '{}');
    const module = { exports: {} };
    const timers = [];
    let activationChanged;
    const starts = [];
    const runReads = [];
    const DurableTaskRuntimeStore = {};
    const base = { employeeId:'employee', startTime:1200, provider:'codex', status:'active' };
    const imports = {
      tsyringe: { container: { resolve: type => type === DurableTaskRuntimeStore ? {
        get: async id => {
          runReads.push(id);
          if (id === 'old-run') return { sessionId: 'previous-task-chat', state: 'succeeded' };
          if (id === 'active-run') return { sessionId: 'active-task-chat', state: 'running' };
          return null;
        },
        getActiveBySessionId: async () => null,
        getResumableBySessionId: async sessionId =>
          sessionId === 'waiting-task-chat' ? { state: 'waiting' } : null,
      } : ({
        ensureStorageLoaded: async () => {}, listPendingApprovalSessionIds: () => ['approval'],
      }) } },
      '@aglit-ai/types': { isHiddenEmployeeId: () => false, isHiddenSessionId: () => false },
      '@aglit-ai/runtime-api/node/conversations/session-config-utils': { patchSessionConfigFile: async () => {} },
      '@aglit-ai/runtime-api/node/conversations/codex-failure-state': { codexFailureCooldownRemaining: () => 0 },
      '@aglit-ai/runtime-api/node/conversations/session-path-resolver': { resolveSessionPath: (_, chat) => chat.sessionId },
      '../api/src/runtime/desktop-approvals': { PausedToolService: {} },
      '../api/src/runtime/desktop-conversation-lifecycle': { readSessionTerminalReason: () => null },
      '../api/src/runtime/desktop-task-runtime': { DurableTaskRuntimeStore },
      '../api/src/services/chat/chat-history-service': { readSessionConfig: session => ({
        taskRunId: {
          'previous-task-chat': 'old-run', 'active-task-chat': 'active-run',
          'waiting-task-chat': 'missing-run',
        }[session],
      }) },
      '../api/src/utils/path-manager': { PathManager: {} },
      '../api/src/services/chat/chat-orchestrator-service': {
        setActiveSessionsChangeCallback: () => () => {},
        getActiveProviderInvocations: () => [
          { ...base, sessionId:'eligible' },
          { ...base, sessionId:'previous-task-chat' },
          { ...base, sessionId:'active-task-chat' },
          { ...base, sessionId:'waiting-task-chat' },
          { ...base, sessionId:'approval' },
          { ...base, sessionId:'paused', pausedByUser:true },
        ],
        hasProviderInvocationOwnerForSession: () => false,
        invokeSession: async input => { starts.push(input); },
        isSessionProviderExplicitlyReleased: () => false,
        readCodexNativeSessionId: session => 'native-' + session,
        wasSessionClarificationRequested: () => false,
        wasSessionUserCancelled: () => false,
      },
    };
    const code = esbuild.transformSync(fs.readFileSync(path.join(__dirname,
      'computer-use-update-chats.ts'), 'utf8'), { loader:'ts', format:'cjs' }).code;
    vm.runInNewContext(code, {
      module, exports:module.exports, process, console, clearTimeout,
      require: name => imports[name] ?? require(name),
      setTimeout: callback => { timers.push(callback); return { unref() {} }; },
    });
    const recovery = module.exports.createComputerUseUpdateChatRecovery({ userDataPath:profile, entries:async () => [] });
    recovery.checkpoint();
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(profile, 'update-chat-recovery.json'), 'utf8')).chats,
      ['eligible', 'previous-task-chat', 'active-task-chat', 'waiting-task-chat'].map(sessionId => ({
        employeeId:'employee', sessionId, startedAt:1200, threadId:'native-' + sessionId,
      })));
    recovery.start([]);
    timers.shift()();
    await new Promise(setImmediate);
    assert.equal(starts.length, 0);
    fs.unlinkSync(hold);
    activationChanged('rename', path.basename(hold));
    timers.shift()();
    await new Promise(setImmediate);
    assert.deepEqual(starts.map(input => input.sessionId), ['eligible', 'previous-task-chat']);
    assert.deepEqual(runReads, ['old-run', 'active-run', 'missing-run']);
    for (const input of starts) {
      assert.equal(input.codexResumeSessionId, 'native-' + input.sessionId);
      assert.equal(input.recordUserMessage, false);
    }
    recovery.stop();
  } finally {
    fs.rmSync(root, { recursive:true, force:true });
  }
});
