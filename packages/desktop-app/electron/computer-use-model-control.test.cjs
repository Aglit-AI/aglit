const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const fixture={exports:{}};
vm.runInNewContext(require('esbuild').transformSync(fs.readFileSync(path.join(__dirname,'../api/src/services/sdk/computer-use-control.ts'),'utf8'),{loader:'ts',format:'cjs'}).code,{module:fixture,exports:fixture.exports});
const validate=fixture.exports.validateComputerUseInput;
test('native model setup/import control rejects unknown credentials and malformed options before dispatch',()=>{
 assert.equal(validate({action:'models-import',provider_id:'codex',home:'/private/codex',name:'Brian'}).provider_id,'codex');
 for(const input of [{action:'models-import',provider_id:'codex',home:'/private/codex',name:'Brian',access_token:'not-accepted'},{action:'models-import',provider_id:'copilot',home:'/private/codex',name:'Brian'},{action:'models-import',provider_id:'codex',home:'/private/codex',name:'\nBrian'},{action:'models-setup'},{action:'models-setup',connection_id:'https://untrusted.test'},{action:'models-proxying',enabled:true}])assert.throws(()=>validate(input));
 assert.equal(validate({action:'models-setup',connection_id:'remote:device'}).connection_id,'remote:device');
});
