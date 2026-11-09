const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const source=fs.readFileSync(path.join(__dirname,'long-lived-proxy-request.ts'),'utf8');const moduleFixture={exports:{}};
vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{module:moduleFixture,exports:moduleFixture.exports,URL});
const {isNativeVoiceOfferProxyRequest:voice}=moduleFixture.exports;
test('only the exact native voice POST receives the negotiation window',()=>{
 for(const prefix of ['/','/api/','/remote-access/api/'])assert.equal(voice('POST',prefix+'chats/original-chat/voice/offer?deviceId=original'),true);
 for(const [method,path] of [['GET','/chats/x/voice/offer'],['POST','/chats/x/voice/stop'],['POST','/chats/x/stream'],['POST','/other/chats/x/voice/offer'],['POST','/chats/x/voice/offer/extra']])assert.equal(voice(method,path),false);
});
