#!/usr/bin/env node
'use strict';
// Scoped release regression requested after the October 2026 approval admission incident.
// Execute production approval/persistence code against disposable fixtures. Never connect to a device.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const ts = require(process.env.AGLIT_REGRESSION_TYPESCRIPT || 'typescript');
const root = path.resolve(process.argv[2] || path.join(__dirname, '../..'));
const serviceDir = path.join(root, 'packages/desktop-app/api/src/services/agent');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-admission-'));
const checks = [];
const failures = [];
const unhandled = [];
const deadline = setTimeout(() => {
  console.error('Approval admission regression exceeded its 15 second total bound');
  fs.rmSync(temp, { recursive: true, force: true }); process.exit(1);
}, 15000);
process.on('unhandledRejection', onUnhandled);
function onUnhandled(error) { unhandled.push(String(error)); }
const external = {
  '@aglit-ai/sdk': { LocalSdkHttpResponseError: class LocalSdkHttpResponseError extends Error {} },
  tsyringe: { inject: () => () => {}, singleton: () => value => value },
  '../chat/chat-orchestrator-service': { setSessionPendingApproval() {}, wasSessionFinalized: () => false },
  '../chat/session-path-resolver': { resolveSessionPath(storage, { agentId, sessionId }) {
    return storage.getFullFilePath(['agents', agentId || 'fixture-agent', 'sessions', sessionId]);
  } },
  '../chat/session-timeline-log': { readRecentSessionTimelineEntries: () => [] },
  './native-mcp-recovery-gate': new Proxy({}, { get: (_, name) => () => { throw new Error(`Unexpected recovery access: ${String(name)}`); } }),
};
function compile(text, filename) {
  const result = ts.transpileModule(text, { fileName: filename, reportDiagnostics: true, compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, experimentalDecorators: true,
    esModuleInterop: true,
  } });
  const errors = result.diagnostics?.filter(item => item.category === ts.DiagnosticCategory.Error) || [];
  assert.equal(errors.length, 0, `TypeScript syntax: ${filename}`);
  return result.outputText;
}
const modules = new Map();
function load(file) {
  file = path.resolve(file);
  if (modules.has(file)) return modules.get(file).exports;
  const module = { exports: {} };
  modules.set(file, module);
  const nativeRequire = createRequire(file);
  const fixtureRequire = id => {
    if (Object.hasOwn(external, id)) return external[id];
    if (id.startsWith('./')) return load(path.resolve(path.dirname(file), `${id}.ts`));
    return nativeRequire(id);
  };
  vm.runInThisContext(`(function(require,module,exports,__filename,__dirname){${compile(fs.readFileSync(file, 'utf8'), file)}\n})`, { filename: file })(fixtureRequire, module, module.exports, file, path.dirname(file));
  return module.exports;
}
const transport = load(path.join(root, 'packages/desktop-app/api/src/standalone/mcp-tool-transport.ts'));
const { PausedToolService } = load(path.join(serviceDir, 'paused-tool-service.ts'));
// Historical candidates predate awaited admission; exercise their actual sync API too.
const prepare = (service, sessionId) => service.preparePendingApprovalsForSession
  ? service.preparePendingApprovalsForSession(sessionId)
  : Promise.resolve(service.listPendingApprovalsForSession(sessionId));
// Use the real if statement, including its real read allowlist expression, from the
// HTTP handler. Extract by AST so setup, DI, providers and native apps are not started.
const admissionFile = path.join(serviceDir, 'agent-management-service.ts');
const admissionSource = fs.readFileSync(admissionFile, 'utf8');
function selectAdmissionBoundary(source, filename) {
  const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
  const classes = ast.statements.filter(node => ts.isClassDeclaration(node) && node.name?.text === 'AgentManagementService');
  assert.equal(classes.length, 1, 'Production agent management class unavailable or ambiguous');
  const methods = classes[0].members.filter(node => ts.isMethodDeclaration(node) && node.name.getText(ast) === 'executeAgentTool');
  assert.equal(methods.length, 1, 'Production executeAgentTool scope unavailable or ambiguous');
  const method = methods[0];
  let gate, readActions, readDecision;
  function visit(node) {
    // Only this handler owns the admission contract; nested functions have their own scope.
    if (node !== method && ts.isFunctionLike(node)) return;
    if (ts.isIfStatement(node) && ts.isBlock(node.thenStatement)) {
      const first = node.thenStatement.statements[0];
      if (first && ts.isVariableStatement(first) && first.declarationList.declarations.some(item => item.name.getText(ast) === 'sessionPendingApprovals')) {
        assert.ok(gate === undefined, 'Production admission gate ambiguous'); gate = node;
      }
    }
    if (ts.isVariableDeclaration(node)) {
      const name = node.name.getText(ast);
      if (name === 'readActions' || name === 'isIndependentlyApprovedRead') {
        const statement = node.parent.parent;
        assert.ok(ts.isVariableStatement(statement), `Production ${name} statement unavailable`);
        if (name === 'readActions') {
          assert.ok(readActions === undefined, 'Production readActions ambiguous'); readActions = statement;
        } else {
          assert.ok(readDecision === undefined, 'Production isIndependentlyApprovedRead ambiguous'); readDecision = statement;
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(method);
  assert.ok(gate && readActions && readDecision, 'Production admission boundary unavailable');
  return { ast, method, gate, readActions, readDecision };
}
const { ast, method, gate, readActions, readDecision } = selectAdmissionBoundary(admissionSource, admissionFile);
const bindings = ['requestSessionId', 'userInitiated', 'hiddenToolCallRequested', 'consumerMode', 'isApprovalResolverTool', 'sessionAutoApprove', 'neverRequiresApproval', 'executeToolsChildCall', 'requiresApproval', 'toolName', 'normalizedToolAction', 'req', 'res', 'verboseLog'];
const gateCode = compile(`async function run(${bindings.join(',')}) { ${readActions.getText(ast)}\n${readDecision.getText(ast)}\n${gate.getText(ast)}\nthis.protectedExecutionCount++; return 'admitted'; }\nmodule.exports=run;`, 'admission-boundary.ts');
const gateModule = { exports: {} };
vm.runInThisContext(`(function(module){${gateCode}\n})`)(gateModule);
const runGate = gateModule.exports;
async function check(name, work) {
  const before = performance.now();
  try { await work(); checks.push({ name, status: 'passed', elapsedMs: Math.round(performance.now() - before) }); }
  catch (error) { failures.push({ name, error: String(error.stack || error) }); }
}
function fixture(name) {
  const userDataPath = path.join(temp, name);
  const sessionId = 'fixture-session', agentId = 'fixture-agent';
  const sessionPath = path.join(userDataPath, 'agents', agentId, 'sessions', sessionId);
  fs.mkdirSync(path.join(sessionPath, 'tool-use'), { recursive: true });
  const db = path.join(userDataPath, 'fixture-storage'); fs.mkdirSync(db);
  let readsPaused = false, releaseRead, readReached;
  const storage = {
    userDataPath,
    getFullFilePath(parts) { return path.join(userDataPath, ...parts); },
    async list() { return fs.readdirSync(db); },
    async get(namespace, id) {
      if (readsPaused) { readReached?.(); await new Promise(resolve => { releaseRead = resolve; }); }
      try { return JSON.parse(fs.readFileSync(path.join(db, id), 'utf8')); } catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
    },
    async put(namespace, id, value) { fs.writeFileSync(path.join(db, id), JSON.stringify(value)); },
    async delete(namespace, id) { fs.unlinkSync(path.join(db, id)); },
  };
  const service = new PausedToolService(storage);
  function entry(id, manual = true) {
    return { id, agentId, sessionId, sessionPath, toolName: manual ? 'p1_system' : 'p1_codex_browser',
      arguments: manual ? { action: 'request_clarification', input_type: 'external_approval' } : { action: 'execute', code: 'fixture' },
      presentation: { resolvedToolId: manual ? 'p1_system' : 'p1_codex_browser', displayName: 'Fixture approval' },
      requestedAt: new Date(Date.now() - 1000).toISOString(), status: 'pending', pausedType: manual ? 'manual' : 'tool' };
  }
  function record(e, kind = 'delivered', index = 0) {
    const value = { request: { toolName: e.toolName, arguments: e.arguments }, response: kind === 'unknown' ? null : { content: [{ type: 'text', text: 'Question delivered to the user. End this turn.' }], isError: false }, isError: false, timestamp: e.requestedAt,
      metadata: { id: e.id, agentId, sessionId, arguments: e.arguments, requestedAt: e.requestedAt, status: kind === 'unknown' ? 'executing' : 'completed', ...(kind === 'unknown' ? { isExecuting: true, provider: 'mcp', mode: 'one-shot' } : { completedAt: new Date().toISOString() }), ...(['approved', 'rejected'].includes(kind) ? { approvalStatus: kind } : {}) } };
    const file = path.join(sessionPath, 'tool-use', `${index}_${e.id}.json`);
    value.metadata.toolUseFileName = path.basename(file);
    fs.writeFileSync(file, JSON.stringify(value)); return file;
  }
  async function add(e) { await service.ensureStorageLoaded(); await storage.put('tool-approvals', e.id, e); service.pendingApprovals.set(e.id, e); }
  return { service, storage, entry, record, add, sessionPath, sessionId,
    holdRead() { readsPaused = true; return new Promise(resolve => { readReached = resolve; }); },
    releaseRead() { readsPaused = false; releaseRead?.(); },
  };
}
async function admit(f, options = {}) {
  const state = { toolApprovalService: f.service, protectedExecutionCount: 0 };
  let response;
  const controller = new AbortController();
  const req = { body: { id: 'fixture-call' }, on() {}, once() {}, off() {}, removeListener() {}, aborted: false, signal: controller.signal };
  const res = { status(code) { assert.equal(code, 200); return this; }, json(value) { response = value; }, on() {}, once() {}, off() {}, removeListener() {} };
  const o = { requestSessionId: f.sessionId, userInitiated: false, hiddenToolCallRequested: false, consumerMode: null, isApprovalResolverTool: false, sessionAutoApprove: false, neverRequiresApproval: false, executeToolsChildCall: false, requiresApproval: true, toolName: 'p1_codex_browser', normalizedToolAction: 'execute', req, res, verboseLog() {}, ...options };
  let timer;
  try {
    const run = runGate.call(state, ...bindings.map(key => o[key]));
    await Promise.race([run, new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('Admission did not answer within 1000ms; local transport watchdog would expire while approval remains unresolved')); }, 1000); })]);
    return { response, protectedExecutionCount: state.protectedExecutionCount };
  } finally { clearTimeout(timer); controller.abort(); }
}
(async () => {
  await check('duplicate admission read definitions fail closed inside the actual handler scope', async () => {
    const insertAt = method.body.getStart(ast) + 1;
    for (const name of ['readActions', 'isIndependentlyApprovedRead']) {
      const ambiguous = admissionSource.slice(0, insertAt) + `\nconst ${name} = {};\n` + admissionSource.slice(insertAt);
      assert.throws(() => selectAdmissionBoundary(ambiguous, admissionFile), new RegExp(`Production ${name} ambiguous`));
    }
    // Unrelated functions cannot replace the selected handler's read contract.
    const unrelated = `${admissionSource}\nfunction unrelatedFixture() { const readActions = {}; const isIndependentlyApprovedRead = true; }`;
    const selected = selectAdmissionBoundary(unrelated, admissionFile);
    assert.equal(selected.readActions.getText(selected.ast), readActions.getText(ast));
    assert.equal(selected.readDecision.getText(selected.ast), readDecision.getText(ast));
  });
  await check('transport classifies ordinary calls and preserves unknown outcomes without replay', async () => {
    assert.equal(transport.resolveMcpTransportDeadline('p1_codex_browser', { action: 'execute' }, false), 60000);
    assert.equal(transport.resolveMcpTransportDeadline('p1_system', { action: 'computer_metrics' }, false), 60000);
    assert.equal(transport.resolveMcpTransportDeadline('p1_system', { action: 'request_clarification' }, false), undefined);
    assert.equal(transport.resolveMcpTransportDeadline('p1_codex_browser', { action: 'execute' }, true), undefined);
    let invocations = 0;
    await assert.rejects(transport.executeWithMcpTransportDeadline(signal => {
      invocations++;
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    }, 20, 'unknown-transport-call'), /Outcome unknown/);
    assert.equal(invocations, 1);
  });
  await check('manual delivery is not an approval decision', async () => {
    const f = fixture('manual'); const e = f.entry('manual-one'); await f.add(e); const deliveredFile = f.record(e); const delivered = JSON.parse(fs.readFileSync(deliveredFile)); delete delivered.metadata.requestedAt; delivered.timestamp = new Date(Date.parse(e.requestedAt) + 168).toISOString(); fs.writeFileSync(deliveredFile, JSON.stringify(delivered));
    assert.equal(f.service.isResolvedApprovalRecord(JSON.parse(fs.readFileSync(path.join(f.sessionPath, 'tool-use', '0_manual-one.json')))), false);
    const pending = await prepare(f.service, f.sessionId);
    assert.equal(pending.length, 1); assert.ok(await f.storage.get('tool-approvals', e.id));
  });
  await check('single unresolved manual request answers before watchdog', async () => {
    const f = fixture('single'); const e = f.entry('manual-unanswered'); await f.add(e);
    const result = await admit(f); assert.equal(result.protectedExecutionCount, 0); assert.equal(result.response.result._meta.result.status, 'pending_approval');
  });
  await check('two unresolved manual requests return promptly and preserve both', async () => {
    const f = fixture('two'); for (const id of ['manual-first', 'manual-second']) { const e = f.entry(id); await f.add(e); f.record(e); }
    const result = await admit(f);
    assert.equal(result.protectedExecutionCount, 0); assert.equal(result.response.result._meta.approvalRequired, true);
    assert.equal(result.response.result._meta.result.status, 'pending_approval'); assert.equal(result.response.result._meta.pendingApprovalCount, 2);
    assert.equal((await prepare(f.service, f.sessionId)).length, 2);
  });
  await check('duplicate cleanup is awaited before admission observes clear', async () => {
    const f = fixture('duplicates'); const e = f.entry('settled-duplicate', false); await f.add(e); f.record(e, 'approved', 0); f.record(e, 'approved', 1);
    const reached = f.holdRead(); let finished = false; const prepared = prepare(f.service, f.sessionId).then(value => { finished = true; return value; });
    await reached;
    await new Promise(resolve => setImmediate(resolve));
    const observedFinished = finished;
    // UI/synchronous reads while reconciliation owns the fence cannot schedule a competing write.
    f.service.listPendingApprovalsForSession(f.sessionId); f.service.getPendingApproval(e.id); f.service.getSessionPausedAction(f.sessionId);
    f.releaseRead(); await prepared; assert.equal(observedFinished, false, 'Admission snapshot returned while exact-ID cleanup still owned its fence'); assert.equal((await prepare(f.service, f.sessionId)).length, 0);
    const result = await admit(f); assert.equal(result.protectedExecutionCount, 1);
    assert.equal(fs.existsSync(path.join(f.sessionPath, '.native-mcp-approval-write-failure.json')), false);
  });
  await check('duplicate cleanup and concurrent admission never collide with synchronous decisions', async () => {
    const f = fixture('admission-race');
    const older = f.entry('older-pending', false); await f.add(older);
    const olderFile = f.record(older, 'unknown'); const original = JSON.parse(fs.readFileSync(olderFile));
    original.metadata.status = 'pending'; original.metadata.approvalStatus = 'pending'; original.metadata.isExecuting = false; original.response = { status: 'pending_approval' }; fs.writeFileSync(olderFile, JSON.stringify(original));
    const settled = f.entry('newer-settled', false); settled.requestedAt = new Date(Date.parse(older.requestedAt) + 100).toISOString(); await f.add(settled); f.record(settled, 'approved', 0); f.record(settled, 'approved', 1);
    const reached = f.holdRead(); const preparing = prepare(f.service, f.sessionId);
    await reached;
    const admitted = admit(f); admitted.catch(() => {});
    await new Promise(resolve => setImmediate(resolve)); f.releaseRead(); await preparing;
    const result = await admitted;
    assert.equal(result.protectedExecutionCount, 0); assert.equal(result.response.result._meta.pendingApprovalId, older.id);
    assert.equal(JSON.parse(fs.readFileSync(olderFile)).metadata.approvalStatus, 'pending');
    assert.equal(fs.existsSync(path.join(f.sessionPath, '.native-mcp-approval-write-failure.json')), false);
  });
  await check('settled legacy response waits and finalized tools reconcile while genuine manual input stays pending', async () => {
    for (const kind of ['legacy-response', 'finalized-tool', 'genuine-manual']) {
      const f = fixture(kind); const e = f.entry(`record-${kind}`, kind !== 'finalized-tool');
      if (kind === 'legacy-response') e.arguments.action = 'respond_to_user';
      await f.add(e); f.record(e, kind === 'finalized-tool' ? 'approved' : 'delivered');
      fs.writeFileSync(path.join(f.sessionPath, 'session-config.json'), JSON.stringify({ awaitingUserMessage: true, respondedAt: new Date().toISOString() }));
      const pending = await prepare(f.service, f.sessionId);
      assert.equal(pending.length, kind === 'genuine-manual' ? 1 : 0);
    }
  });
  await check('real approved and rejected decisions retain their meaning', async () => {
    for (const decision of ['approved', 'rejected']) {
      const f = fixture(decision); const e = f.entry(`decision-${decision}`, false); await f.add(e);
      const file = f.record(e, 'unknown'); const value = JSON.parse(fs.readFileSync(file));
      value.metadata.status = 'pending'; value.metadata.approvalStatus = 'pending'; value.metadata.isExecuting = false; value.response = { status: 'pending_approval' }; fs.writeFileSync(file, JSON.stringify(value));
      f.service.resolvePendingApproval(e.id, { status: decision });
      assert.equal((await f.service.waitForApprovalResolution(e.id, { pollerKind: 'dependency_waiter' })).status, decision);
      assert.equal(JSON.parse(fs.readFileSync(file)).metadata.approvalStatus, decision);
      // saveToStorage is intentionally asynchronous; drain through the same session fence.
      await new Promise(resolve => setImmediate(resolve));
    }
  });
  await check('unknown execution outcome remains pending and is never replayed', async () => {
    const f = fixture('unknown'); const e = f.entry('unknown-call', false); await f.add(e); const file = f.record(e, 'unknown'); const bytes = fs.readFileSync(file, 'utf8');
    const result = await admit(f); assert.equal(result.protectedExecutionCount, 0); assert.equal(result.response.result._meta.result.status, 'pending_approval');
    assert.equal(fs.readFileSync(file, 'utf8'), bytes); assert.ok(await f.storage.get('tool-approvals', e.id));
  });
  await check('pending reads use only the existing independently approved read contract', async () => {
    const f = fixture('reads'); const e = f.entry('manual-read'); await f.add(e); f.record(e);
    const safe = await admit(f, { toolName: 'p1_file', normalizedToolAction: 'view', requiresApproval: false }); assert.equal(safe.protectedExecutionCount, 1);
    const requiresApproval = await admit(f, { toolName: 'p1_file', normalizedToolAction: 'view', requiresApproval: true }); assert.equal(requiresApproval.protectedExecutionCount, 0);
    const nativeRead = await admit(f, { toolName: 'p1_codex_browser', normalizedToolAction: 'execute', requiresApproval: false }); assert.equal(nativeRead.protectedExecutionCount, 0);
  });
  await new Promise(resolve => setImmediate(resolve));
  if (unhandled.length) failures.push({ name: 'no unhandled asynchronous approval failures', errors: unhandled });
  const report = { kind: 'tool-admission-regression-v1', sourceCommit: process.env.RELEASE_SOURCE || null, sourceRoot: root, productionBoundary: 'actual PausedToolService and approval persistence modules; AST-selected actual HTTP admission gate and read contract', fixtureBoundary: 'temporary file storage adapter; session path/timeline/UI notification services; no native/provider/HTTP transport execution', checks, failures };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (process.env.AGLIT_REGRESSION_REPORT) fs.writeFileSync(process.env.AGLIT_REGRESSION_REPORT, `${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = failures.length ? 1 : 0;
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  clearTimeout(deadline); process.removeListener('unhandledRejection', onUnhandled); fs.rmSync(temp, { recursive: true, force: true });
});
