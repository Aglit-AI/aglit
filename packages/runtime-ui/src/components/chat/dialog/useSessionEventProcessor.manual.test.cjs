const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const { build } = require('esbuild');

async function load() {
  const source = path.join(__dirname, 'useSessionEventProcessor.ts');
  const result = await build({
    entryPoints: [source], bundle: true, platform: 'node', format: 'cjs', write: false,
    plugins: [{ name: 'effect-harness', setup(b) {
      b.onResolve({ filter: /^react$|sessionEventsManager$|sessionConversationStore$|taskAssignmentAttention$/ }, a => ({ path: a.path, namespace: 'fixture' }));
      b.onLoad({ filter: /.*/, namespace: 'fixture' }, a => ({ loader: 'js', contents:
        a.path === 'react' ? 'exports.useEffect = (fn, deps) => globalThis.__approvalEffects.push({fn,deps});' :
        a.path.endsWith('sessionConversationStore') ? 'exports.useSessionConversationStore = selector => selector({conversations:{}}); exports.areConversationsEquivalent = () => true;' :
        a.path.endsWith('taskAssignmentAttention') ? 'exports.taskAssignmentAttention = () => null;' :
        'exports.sessionEventsManager = {};'
      }));
    }}],
  });
  const m = new Module(source, module); m.filename = source; m.paths = module.paths;
  m._compile(result.outputFiles[0].text, source);
  return m.exports.useSessionEventProcessor;
}

test('manual input suppresses stale tool approvals and converges after reconciliation', async () => {
  const hook = await load();
  const stale = { id: 'old-tool', toolName: 'p1_browser', approvalStatus: 'pending', arguments: {}, timestamp: new Date(0) };
  const manual = { id: 'question', type: 'manual', status: 'pending', sessionId: 'chat' };
  let approval = { id: 'old-tool', type: 'tool', status: 'pending', sessionId: 'chat' };
  let hydrations = 0;
  const params = {
    sessionId: 'chat', sessionIdRef: {current:'chat'}, storeSessionKey:'chat', employeeId:'employee',
    currentSession:{id:'chat', employeeId:'employee', messages:[], toolExecutions:[stale]},
    initialSession:null, storeActiveSession:{pausedAction:manual, hasPendingApproval:true},
    wasResolvedApproval:()=>false, pendingApprovalHydrationAttemptAtRef:{current:{}},
    isOpen:true, hydrateSession:()=>{hydrations += 1;},
    setPendingToolApproval:update=>{approval=typeof update==='function'?update(approval):update;},
  };
  function reconcile() {
    globalThis.__approvalEffects=[];
    hook({...params,pendingToolApproval:approval});
    // Execute only approval reconciliation; transport/history effects remain outside this harness.
    const effect=globalThis.__approvalEffects.find(e=>e.deps.includes(params.wasResolvedApproval) && e.deps.includes(params.hydrateSession));
    assert.ok(effect); effect.fn();
  }
  reconcile(); assert.equal(approval,null);
  reconcile(); assert.equal(approval,null);
  assert.equal(hydrations,0);
  approval={id:'other',sessionId:'other-chat',status:'pending'};
  const other=approval; reconcile(); assert.equal(approval,other);
  params.storeActiveSession={}; params.hydrateSession=()=>{};
  approval=null; reconcile(); assert.equal(approval.id,'old-tool');
  delete globalThis.__approvalEffects;
});
