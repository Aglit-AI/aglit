const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');const {EventEmitter}=require('node:events');
const source=ts.transpileModule(fs.readFileSync(path.join(__dirname,'codex-native-voice-handler.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(authorized=true){const invocations=[],module={exports:{}};const principal={assertCurrent:async()=>{},canReadSession:()=>authorized};
 const imports={
 '../services/provider/codex-resident-policy':{usesResidentCodexOwner:()=>true},
 '../../source-development-sdk-operator':{isSourceDevelopmentSdkOperator:()=>false},
 '../services/sdk/customer-guest-console-principal':{customerGuestConsoleReceipt:()=>principal},
 '@aglit-ai/runtime-api/node/conversations/canonical-chat-scope':{assertCanonicalChatScope:()=>{}},
 '@aglit-ai/runtime-api/node/conversations/session-config-utils':{getLocalSessionDeviceId:()=> 'original-device'},
 '../services/sdk/local-sdk-authorization':{isAuthenticatedLocalSdkRequest:()=>false},
 '../services/chat/chat-orchestrator-service':{invokeSession:async input=>{invocations.push(input);return true;},wasSessionUserCancelled:()=>false},
 '../middleware/native-history-routing':{nativeHistoryRequestBinding:()=>null},
 '../services/provider/codex-native-invocation':{answerOwnedCodexVoice:async options=>{await options.prepareOwner(new AbortController().signal);return {sdp:'owned-answer'};}},
 './model-connections-router':{validateModelOperation:()=>{}}};
 vm.runInNewContext(source,{module,exports:module.exports,AbortController,require:id=>{if(!(id in imports))throw Error(id);return imports[id];}});
 const res=new EventEmitter();res.statusCode=200;res.status=function(code){this.statusCode=code;return this;};res.json=function(value){this.body=value;return this;};
 const req={params:{sessionId:'original-chat'},query:{},body:{employeeId:'original-employee',callId:'original-call',sdp:'offer',voice:'eve'}};
 return {invocations,res,run:()=>module.exports.createCodexNativeVoiceHandler({},false)(req,res)};
}
test('voice startup resumes the saved account without overriding its provider or model',async()=>{
 const f=fixture();await f.run();assert.equal(f.res.statusCode,200);assert.equal(f.invocations.length,1);const input=f.invocations[0];
 assert.equal(input.sessionId,'original-chat');assert.equal(input.employeeId,'original-employee');assert.equal(input.provider,undefined);assert.equal(input.model,undefined);assert.equal(input.voiceMode,true);assert.equal(input.recordUserMessage,false);
});
test('a caller without the original chat authority cannot prepare a native owner',async()=>{
 const f=fixture(false);await f.run();assert.equal(f.res.statusCode,403);assert.equal(f.invocations.length,0);
});
