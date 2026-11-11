const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ts = require('typescript');
const source=fs.readFileSync(path.join(__dirname,'provider-request-handler.ts'),'utf8');
const expression=source.match(/const nativeVoicePreparation = ([\s\S]*?);/)[1];
function admitted(overrides={}) {
 return vm.runInNewContext(expression,{internalDispatch:true,voiceMode:true,query:'',sessionId:'saved-chat',recordUserMessage:false,suppressUserMessageLog:true,...overrides});
}
test('an admitted saved Aglit chat can prepare voice before resolving its native thread',()=>assert.equal(admitted(),true));
test('public and incomplete requests cannot prepare an empty native owner',()=>{
 for(const input of [{internalDispatch:false},{voiceMode:false},{sessionId:''},{query:'hello'},{recordUserMessage:true},{suppressUserMessageLog:false}]) assert.equal(admitted(input),false);
});

test('standalone Voice preparation retains its native owner without retaining ordinary text', () => {
  const allowed = source.match(/const residentOwnerAllowed = ([^;]+);/)[1];
  const retain = source.match(/retainCodexProcess: ([^,]+),/)[1];
  const orchestrator = fs.readFileSync(path.join(__dirname, '../chat/chat-orchestrator-service.ts'), 'utf8');
  const admittedRetention = orchestrator.match(/const retainCodexProcess = ([\s\S]+?);/)[1];
  const spawn = orchestrator.match(/resident: ([^,]+),/)[1];
  const evaluate = (options = {}) => {
    const context = { usesResidentCodexOwner: () => false, nativeVoicePreparation: admitted(),
      effectiveProviderForAgent: 'codex', hiddenInvocation: false, isSubInvocation: false,
      isPrewarmInvocation: false, nativeExecution: false, ...options };
    const residentOwnerAllowed = vm.runInNewContext(allowed, context);
    const request = { retainCodexProcess: vm.runInNewContext(retain, { ...context, residentOwnerAllowed }),
      isSubInvocation: context.isSubInvocation };
    const retainCodexProcess = vm.runInNewContext(admittedRetention,
      { request, provider: context.effectiveProviderForAgent });
    return vm.runInNewContext(spawn, { retainCodexProcess,
      params: { nativeHistoryScope: { nativeExecution: context.nativeExecution } } });
  };
  assert.equal(evaluate(), true);
  assert.equal(evaluate({ nativeVoicePreparation: admitted({ internalDispatch: false }) }), false);
  assert.equal(evaluate({ nativeVoicePreparation: admitted({ voiceMode: false }) }), false);
  assert.equal(evaluate({ nativeExecution: true }), false);
  for (const options of [{ hiddenInvocation: true }, { isSubInvocation: true }, { isPrewarmInvocation: true }]) {
    assert.equal(evaluate(options), false);
  }
  assert.equal(evaluate({ nativeVoicePreparation: false, usesResidentCodexOwner: () => true }), true);
});

function voicePreparationHarness() {
  const native = fs.readFileSync(path.join(__dirname, 'codex-native-invocation.ts'), 'utf8');
  const source = native.slice(native.indexOf('type NativeVoicePreparation ='),
    native.indexOf('/** In-memory original-process proof'));
  const activeNativeConversations = new Map();
  const exports = {};
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, {
    exports, activeNativeConversations, pendingNativeVoiceOffers: new Map(),
    AbortController, setTimeout, clearTimeout,
  });
  return { ...exports, activeNativeConversations };
}

test('the offer joins the initialized chat’s preparation without starting a second owner', async () => {
  const { prepareNewNativeVoiceOwner, answerOwnedCodexVoice, activeNativeConversations } = voicePreparationHarness();
  let preparations = 0;
  prepareNewNativeVoiceOwner('chat', 'employee', async () => {
    preparations++;
    return true;
  });
  // The dispatch acknowledgement precedes opening the native thread.
  await new Promise(resolve => setImmediate(resolve));
  const answer = answerOwnedCodexVoice({
    sessionId: 'chat', employeeId: 'employee', input: { callId: 'call' },
    assertAuthorized: async () => {},
    prepareOwner: async () => assert.fail('The authorized init is already preparing this chat'),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(preparations, 1);
  activeNativeConversations.set('chat', { startVoice: async () => ({ sdp: 'answer' }) });
  assert.equal((await answer).sdp, 'answer');
});

test('a failed early preparation falls back to the authorized offer', async () => {
  const { prepareNewNativeVoiceOwner, answerOwnedCodexVoice, activeNativeConversations } = voicePreparationHarness();
  prepareNewNativeVoiceOwner('chat', 'employee', async () => false);
  const answer = await answerOwnedCodexVoice({
    sessionId: 'chat', employeeId: 'employee', input: { callId: 'call' },
    assertAuthorized: async () => {},
    prepareOwner: async () => {
      activeNativeConversations.set('chat', { startVoice: async () => ({ sdp: 'fallback' }) });
      return true;
    },
  });
  assert.equal(answer.sdp, 'fallback');
});
