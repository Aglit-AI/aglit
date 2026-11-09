const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const source=fs.readFileSync(path.join(__dirname,'ChatDialog.tsx'),'utf8'),ast=ts.createSourceFile('chat.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let declaration;
function visit(node){if(ts.isVariableDeclaration(node)&&node.name.getText(ast)==='resolveVoiceProviderSettings')declaration=node.getText(ast);ts.forEachChild(node,visit);}visit(ast);assert.ok(declaration);
const compile=source=>ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const selection={exports:{}};vm.runInNewContext(compile(fs.readFileSync(path.join(__dirname,'../../../../../types/src/realtime-voice-selection.ts'),'utf8')),{module:selection,exports:selection.exports});
async function resolve(agent,resolvedApiAgent,currentSession,fresh=resolvedApiAgent){const module={exports:{}};vm.runInNewContext(compile('const '+declaration+';module.exports=resolveVoiceProviderSettings;'),{module,exports:module.exports,useCallback:cb=>cb,agent,resolvedApiAgent,currentSession,employeeId:"original",effectiveRemoteDeviceId:"original-device",agentSettingsAction:async(_section,id,_values,device)=>{assert.equal(id,"original");assert.equal(device,"original-device");return {agent:fresh??{}}}});return module.exports();}
test('fresh authorized Grok settings override generic Codex harness settings',async()=>{
 const settings=await resolve({providerSettings:{chatProvider:'codex',voiceGender:'female'}},{providerSettings:{chatProvider:'grok',voiceGender:'female',chatEndpointId:'original-grok'}},{});
 assert.equal(selection.exports.selectProviderRealtimeVoice(settings).voice,'eve');assert.equal(settings.chatEndpointId,'original-grok');
});
test('a chat-specific Grok account retains male voice and its own account',async()=>{
 const settings=await resolve({providerSettings:{chatProvider:'codex'}},{providerSettings:{chatProvider:'codex',voiceGender:'male',chatEndpointId:'default'}},{sessionContext:{providerSettings:{chatProvider:'grok',chatEndpointId:'chat-grok'}}});
 assert.equal(selection.exports.selectProviderRealtimeVoice(settings).voice,'rex');assert.equal(settings.chatEndpointId,'chat-grok');
});
test('missing chat preferences preserve the authorized employee gender',async()=>{
 const settings=await resolve(undefined,{providerSettings:{chatProvider:'grok',voiceGender:'male'}},undefined);
 assert.equal(selection.exports.selectProviderRealtimeVoice(settings).voice,'rex');
});

test('the next call reads a saved male gender instead of mounted female preferences',async()=>{
 const settings=await resolve({providerSettings:{chatProvider:'grok',voiceGender:'female'}},{providerSettings:{chatProvider:'grok',voiceGender:'female'}},{sessionContext:{providerSettings:{chatProvider:'grok',voiceGender:'female'}}},{providerSettings:{chatProvider:'grok',voiceGender:'male'}});
 assert.equal(selection.exports.selectProviderRealtimeVoice(settings).voice,'rex');
});
