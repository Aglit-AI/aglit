const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const source=fs.readFileSync(path.join(__dirname,'user-oauth-router.ts'),'utf8');
const ast=ts.createSourceFile('router.ts',source,ts.ScriptTarget.Latest,true);let method;
function visit(node){if(ts.isMethodDeclaration(node)&&node.name?.getText(ast)==='getAccessTokenAndRefreshIfExpired')method=node.getText(ast);ts.forEachChild(node,visit);}visit(ast);assert.ok(method);
const code=ts.transpileModule('class UserOAuthRouter { static async refreshAccessToken(storage) { return storage.refresh(); } '+method+' }; module.exports=UserOAuthRouter;',{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function fixture({expiresAt=new Date(Date.now()+60000).toISOString(),active=true,response,networkError,refreshed=null}={}){
 let refreshes=0,validations=0;const session={user:{provider:'google'},tokens:{accessToken:'fixture-token',expiresAt},session:{isActive:active}};
 const storage={get:async()=>({userSessions:{one:session}}),refresh:async()=>{refreshes++;return refreshed;}};
 const module={exports:{}};vm.runInNewContext(code,{module,exports:module.exports,Date,AbortSignal,oauthValidationTransportBackoff:new WeakMap(),cachedAccessToken:null,TOKEN_VALIDATION_CACHE_TTL_MS:300000,
 OAuthStorageHelper:{STORAGE_KEY:'oauth',getExplicitCurrentSession:()=>session.session.isActive?session:null},normalizePublicApiRefreshProvider:value=>value,
 fetch:async()=>{validations++;if(networkError)throw networkError;return response;}});
 return {read:()=>module.exports.getAccessTokenAndRefreshIfExpired(storage),refreshes:()=>refreshes,validations:()=>validations,session};
}
test('temporary validation failure retains the active unexpired account token',async()=>{
 const f=fixture({networkError:Error('network unavailable')});assert.equal(await f.read(),'fixture-token');assert.equal(f.refreshes(),0);
});
test('validation outage never admits expired or invalid-expiry tokens',async()=>{
 for(const expiresAt of [new Date(Date.now()-1000).toISOString(),'invalid'])assert.equal(await fixture({expiresAt,networkError:Error('timeout')}).read(),null);
});
test('explicit sign-out never returns the retained token',async()=>assert.equal(await fixture({active:false,networkError:Error('offline')}).read(),null));
test('an explicit authentication rejection still requires successful refresh',async()=>{
 for(const status of [400,401]){const f=fixture({response:{ok:false,status}});assert.equal(await f.read(),null);assert.equal(f.refreshes(),1);}
 const f=fixture({response:{ok:false,status:401},refreshed:'fresh-fixture-token'});assert.equal(await f.read(),'fresh-fixture-token');assert.equal(f.refreshes(),1);
});
test('successful canonical validation retains its normal token result',async()=>assert.equal(await fixture({response:{ok:true,status:200}}).read(),'fixture-token'));

test('a validation outage backs off repeated owner checks while checking local revocation and expiry',async()=>{
 const f=fixture({networkError:Error('offline')});assert.equal(await f.read(),'fixture-token');assert.equal(await f.read(),'fixture-token');assert.equal(f.validations(),1);
 f.session.tokens.expiresAt=new Date(Date.now()-1000).toISOString();assert.equal(await f.read(),null);
 f.session.tokens.expiresAt=new Date(Date.now()+60000).toISOString();f.session.session.isActive=false;assert.equal(await f.read(),null);
});
