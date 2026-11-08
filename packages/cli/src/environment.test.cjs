'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
function fixture(bin,env={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-cli-environment-'));fs.mkdirSync(path.join(root,'src'));fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({bin}));
 const module={exports:{}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'environment.cjs'),'utf8'),{module,exports:module.exports,require,__dirname:path.join(root,'src'),process:{env}});
 return {api:module.exports,env,close(){fs.rmSync(root,{recursive:true,force:true});}};
}
test('npm staging bin defaults to the staging installation and account origin',()=>{const f=fixture({'aglit-staging':'bin/aglit.cjs'});try{const selected=f.api.configure();assert.equal(selected.name,'staging');assert.equal(selected.identity.appOrigin,'https://staging.aglit.ai');assert.equal(selected.rootName,'Aglit Computer Use (Staging)');assert.equal(f.env.AGLIT_CLI_ENVIRONMENT,'staging');assert.equal(f.api.current().name,'staging');}finally{f.close();}});
test('ordinary CLI defaults remain production and explicit environment selection remains available',()=>{const f=fixture({aglit:'bin/aglit.cjs'});try{assert.equal(f.api.configure().name,'production');assert.equal(f.api.configure('staging').name,'staging');assert.throws(()=>f.api.configure('production'),/conflicts with its launcher/);}finally{f.close();}});
test('ambiguous staging launcher metadata fails before any installation is selected',()=>{for(const bin of [{'aglit-staging':'other.cjs'},{aglit:'bin/aglit.cjs','aglit-staging':'bin/aglit.cjs'}]){const f=fixture(bin);try{assert.throws(()=>f.api.configure(),/launcher metadata differs/);assert.equal(f.env.AGLIT_CLI_ENVIRONMENT,undefined);}finally{f.close();}}});
