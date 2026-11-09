const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'provider-request-handler.ts'),'utf8');
const expression=source.match(/const nativeVoicePreparation = ([\s\S]*?);/)[1];
function admitted(overrides={}) {
 return vm.runInNewContext(expression,{internalDispatch:true,voiceMode:true,query:'',sessionId:'saved-chat',recordUserMessage:false,suppressUserMessageLog:true,...overrides});
}
test('an admitted saved Aglit chat can prepare voice before resolving its native thread',()=>assert.equal(admitted(),true));
test('public and incomplete requests cannot prepare an empty native owner',()=>{
 for(const input of [{internalDispatch:false},{voiceMode:false},{sessionId:''},{query:'hello'},{recordUserMessage:true},{suppressUserMessageLog:false}]) assert.equal(admitted(input),false);
});
