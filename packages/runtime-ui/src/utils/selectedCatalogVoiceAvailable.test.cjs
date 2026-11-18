const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const moduleFixture={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'selectedCatalogVoiceAvailable.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{module:moduleFixture,exports:moduleFixture.exports});
const {selectedCatalogVoiceAvailable:available}=moduleFixture.exports;
const account=(id,provider,voice=true)=>({id,available:true,native_voice:voice,models:[{id:'model',provider}]});
const catalog={success:true,settings:{connectionId:'grok'},accounts:[account('codex','codex'),account('grok','grok')]};
test('the selected Grok account advertises its own voice',()=>assert.equal(available(catalog,'grok'),true));
test('another account with voice never grants access to a selected account without voice',()=>assert.equal(available({...catalog,accounts:[account('codex','codex'),account('grok','grok',false)]},'grok'),false));
test('a chat-specific connection takes precedence over the employee default',()=>assert.equal(available({...catalog,settings:{connectionId:'codex'}},'grok','grok'),true));
test('provider mismatch, missing or unavailable account cannot advertise voice',()=>{
 assert.equal(available(catalog,'gemini'),false);assert.equal(available(catalog,'grok','missing'),false);
 assert.equal(available({...catalog,accounts:[{...account('grok','grok'),available:false}]},'grok'),false);
});
test('an inherited provider follows the actual selected account',()=>assert.equal(available(catalog,undefined),true));
test('invalid discovery is a retryable failure instead of an access decision',()=>assert.throws(()=>available({success:false},'grok'),/catalog unavailable/));
test('the saved voice account is independent of the text provider and connection', () => {
  const voice = { id: 'local:voice:gemini:original', available: true, native_voice: true, models: [] };
  const accounts = [...catalog.accounts, voice];
  const settings = { connectionId: 'text-pool', voiceConnectionId: voice.id };
  assert.equal(available({ ...catalog, accounts, settings }, 'codex', 'text-pool'), true);
  assert.equal(available({ ...catalog, accounts, settings }, 'grok', 'grok'), true);
});
test('an unavailable selected voice account cannot advertise or fall back to the text account', () => {
  const settings = { ...catalog.settings, voiceConnectionId: 'local:voice:gemini:original' };
  assert.equal(available({ ...catalog, settings }, 'grok'), false);
});
