const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const ts = require('typescript');
require.extensions['.ts'] = (m, file) => m._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS} }).outputText, file);
let calls = [];
const cryptoAdapter = {
 configureRemoteSessionEncryptionRuntimeContext() {}, configureRequestSigningRuntimeContext() {},
 deleteSigningKey: async()=>{}, clearEncryptionKey: async()=>{}, clearDerivedKeyCache() {},
 runRemoteSessionCredentialUpdate: async fn => fn(),
 getEncryptionKeyInfo: async () => ({publicKeyBase64:'client-encryption'}),
 getSigningKeyInfo: async () => ({publicKeyBase64:'client-signing'}),
 storeEncryptionKeyPair: async () => calls.push('store-encryption'),
 setServerEncryptionPublicKey: async () => calls.push('store-server'),
};
const old = Module._load;
Module._load = function(id, parent, main) {
 if (parent?.filename.endsWith('browser-remote-session-manager.ts') && (id === './browser-remote-session-client' || id === '@aglit-ai/crypto/request-signing')) return cryptoAdapter;
 return old.call(this,id,parent,main);
};
const {createPublicApiSecurityManager} = require('../../public-api-client/src/browser-remote-session-manager.ts');
Module._load = old;
const payload = {authenticated:true,authenticatedEmail:'a@example.test',sessionToken:'token',sessionId:'session',serverEncryptionPublicKey:'server',deviceIdentityProof:{version:2}};
const options = {logPrefix:'test',encryptionKeyPair:{privateKey:{},publicKeyBase64:'client-encryption'}};
function setup(overrides={}, initialAccount='a@example.test') {
 let account=initialAccount, device='one';
 calls=[];
 const manager=createPublicApiSecurityManager({
  verifyDeviceIdentity: async (_payload,expected) => {calls.push('verify');assert.ok(expected.identityScope.includes(account));return {verifiedIdentityFingerprint:'a'.repeat(64),identityVerifiedByUser:true};},
  onAuthenticatedBootstrapCommitted: async () => {calls.push('native-ack');},
  setRemoteSessionToken: () => calls.push('token'),setRemoteSessionId:()=>calls.push('session'),setRemoteUserEmail:()=>calls.push('email'),
  setPublicChatAuthSessionId(){calls.push('unbound-auth')},setPublicChatSessionOwnerToken(){calls.push('unbound-owner')},applyRemoteResolvedContextPayload(){calls.push('unbound-context')},applyWorkspaceAccessPayload(){calls.push('unbound-access')},clearRemoteSessionToken(){},clearRemoteSessionId(){},clearPublicChatAuthSessionId(){},
  ...overrides,
 });
 manager.configureRuntimeSecurity({getEncryptionStorageKey:()=>JSON.stringify([account,device]),getAuthenticationScopeKey:()=>device,getAuthenticatedEmail:()=>account,getDeviceId:()=>device});
 return {manager, getAccount:()=>account, setAccount:email=>{account=email}, switchAccount:()=>{account='b@example.test';},switchDevice:()=>{device='two';}};
}
test('all bootstrap paths require account-bound proof and acknowledge native before publication',async()=>{
 const {manager}=setup();
 await manager.applyBootstrapPayload({...payload,authSessionId:'relay-token',sessionOwnerToken:'relay-owner',aglitAccess:{admin:true},resolvedAgentId:'relay-agent'},{logPrefix:'test'});
 assert.deepEqual(calls,['verify','native-ack','store-server','token','session']);
 calls=[];
 await manager.commitAuthenticatedBootstrap(payload,options);
 assert.deepEqual(calls,['verify','native-ack','store-encryption','token','session']);
 await assert.rejects(()=>manager.applyBootstrapPayload({sessionToken:'attacker'},{logPrefix:'test'}),/missing authenticated/);
 await assert.rejects(()=>manager.applyBootstrapPayload({...payload,authenticatedEmail:'b@example.test'},{logPrefix:'test'}),/account/);
});
test('account switch during pairing and failed native acknowledgment publish no keys or tokens',async()=>{
 let ctx;
 ctx=setup({verifyDeviceIdentity:async()=>{ctx.switchAccount();return {verifiedIdentityFingerprint:'a'.repeat(64),identityVerifiedByUser:true};}});
 await assert.rejects(()=>ctx.manager.commitAuthenticatedBootstrap(payload,options),/scope changed/);
 assert.deepEqual(calls,[]);
 ctx=setup({onAuthenticatedBootstrapCommitted:async()=>{throw Error('native rejected');}});
 await assert.rejects(()=>ctx.manager.applyBootstrapPayload(payload,{logPrefix:'test'}),/native rejected/);
 assert.deepEqual(calls,['verify']);
 ctx=setup({onAuthenticatedBootstrapCommitted:async()=>{ctx.switchDevice();}});
 await assert.rejects(()=>ctx.manager.commitAuthenticatedBootstrap(payload,options),/scope changed/);
 assert.deepEqual(calls,['verify']);
});

test('cold public login establishes the account before the unchanged verified bootstrap manager runs',async()=>{
 const ctx=setup({},null);
 await assert.rejects(()=>ctx.manager.commitAuthenticatedBootstrap(payload,options),/account/);
 global.window={location:{origin:'https://console.aglit.ai',pathname:'/employees/one/chats/chat-one'}};
 global.fetch=async()=>Response.json({user:{email:'a@example.test'}});
 const previous=Module._load;
 Module._load=function(id,parent,main){
  if(parent?.filename.endsWith('/remoteAuthenticatedAccount.ts') && id==='../config/api') return {
   getRemotePublicApiAuthHeaders:()=>({}),getRemoteUserAuthHeaders:()=>({}),getRemoteUserEmail:ctx.getAccount,setRemoteUserEmail:ctx.setAccount,
   isRemoteAccessPagePath:()=>false,isRemoteChatPagePath:()=>true,
  };
  return previous.call(this,id,parent,main);
 };
 let fetchAccount;
 try {fetchAccount=require('../../desktop-app/src/utils/remoteAuthenticatedAccount.ts').fetchRemoteAuthenticatedAccountEmail;}
 finally {Module._load=previous;}
 assert.equal(await fetchAccount(),'a@example.test');
 await ctx.manager.commitAuthenticatedBootstrap(payload,options);
 assert.deepEqual(calls,['verify','native-ack','store-encryption','token','session']);
});

test('endpoint key refresh preserves the separate public account credential',async()=>{
 let publicCredential='synthetic-public-login';
 const ctx=setup({clearPublicChatAuthSessionId:()=>{publicCredential=null;}});
 await ctx.manager.commitAuthenticatedBootstrap(payload,options);
 assert.equal(publicCredential,'synthetic-public-login');
 await ctx.manager.commitAuthenticatedBootstrap(payload,options);
 assert.equal(publicCredential,'synthetic-public-login');
 await assert.rejects(()=>ctx.manager.commitAuthenticatedBootstrap({...payload,authenticatedEmail:'other@example.test'},options),/account/);
 assert.equal(publicCredential,'synthetic-public-login');
 await ctx.manager.clearCredentialState();
 assert.equal(publicCredential,null);
});
