const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const esbuild = require('esbuild');

test('actual token reader: native authorization fixtures, cache hits, expiry and rejection', async t => {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(process.env.AGLIT_TEST_OUTPUT_ROOT ?? os.tmpdir()), 'token-reader-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const home = path.join(directory,'home'), profile = path.join(home,'Library/Application Support/Aglit Customer Guest/profile');
  fs.mkdirSync(path.join(profile,'ipc'), { recursive: true, mode: 0o700 });
  let parent = profile; while (parent !== directory) { fs.chmodSync(parent,0o700); parent=path.dirname(parent); }
  const owner = {kind:'customer-local-guest-owner-v1',installationId:randomUUID(),hostBinding:'customer-mac:'+'a'.repeat(64),
    vmId:'aglit-'+randomUUID(),guestUid:process.getuid(),enrollmentRevision:randomUUID()};
  const model = require('@aglit-ai/types').PROVIDER_MODELS.codex[0].id;
  const selection = {...owner,kind:'customer-mac-model-selection-v1',provider:'codex',accountId:randomUUID(),model};
  const write = (name,value) => fs.writeFileSync(path.join(profile,name),JSON.stringify(value),{mode:0o600});
  write('mac-model-selection.json',selection);
  write('customer-model-transport.json',{version:2,purpose:'inference',baseUrl:'http://127.0.0.1:49281',token:'a'.repeat(64),connectionId:randomUUID()});
  write('ipc/sdk-ipc.json',{token:'fixture-sdk-token'});
  const source = path.join(__dirname,'customer-development-codex-account.ts'), outfile = path.join(directory,'reader.cjs');
  await esbuild.build({entryPoints:[source],outfile,bundle:true,platform:'node',format:'cjs',logLevel:'silent',plugins:[{
    name:'isolated-native-fixture',setup(build) {
      build.onResolve({filter:/customer-guest-local-owner$/},()=>({path:'owner',namespace:'fixture'}));
      build.onResolve({filter:/^node:os$/},()=>({path:'os',namespace:'fixture'}));
      build.onResolve({filter:/^@aglit-ai\/types$/},()=>({path:'types',namespace:'fixture'}));
      build.onResolve({filter:/^@aglit-ai\/runtime-api\/provider\/expiring-credentials$/},()=>({path:require.resolve('@aglit-ai/runtime-api/provider/expiring-credentials')}));
      build.onLoad({filter:/.*/,namespace:'fixture'},args=>({loader:'js',contents:args.path==='owner'
        ? `export const readCustomerGuestLocalOwner=()=>Object.freeze(${JSON.stringify(owner)});`
        : args.path==='os' ? `export default {userInfo:()=>({homedir:${JSON.stringify(home)}})};`
        : `export const PROVIDER_MODELS=${JSON.stringify({codex:[{id:model}]})};`}));
    },
  }]});
  const originalFetch=global.fetch, originalNow=Date.now, originalEnv={...process.env};
  let clock=originalNow(), brokerCalls=0, refreshCalls=0, revoked=false;
  Date.now=()=>clock;
  process.env.NODE_ENV='development';process.env.AGLIT_LOCAL_GUEST='1';
  for(const key of ['AGLIT_MANAGED_DEVICE','AGLIT_MANAGED_RUNTIME','AGLIT_MANAGED_DEVICE_ID','AGLIT_DEV_SIGNED_CUSTOMER_CONTAINER'])delete process.env[key];
  global.fetch=async(url,init)=>{
    const body=JSON.parse(init.body);
    if(String(url).endsWith('/customer-guest/session-authority')) {
      assert.equal(init.headers['x-aglit-sdk-authorization'],'fixture-sdk-token');
      return new Response(JSON.stringify({local_installation_id:owner.installationId,sessionId:body.sessionId}),{status:revoked?403:200});
    }
    assert.equal(String(url),'http://127.0.0.1:49281/backend-api/codex/development-auth-tokens');
    assert.equal(init.headers.authorization,'Bearer '+'a'.repeat(64));
    brokerCalls++; if(body.refresh)refreshCalls++;
    if(body.refresh&&body.expectedAccountId!=='provider-account')return new Response('{}',{status:403});
    await new Promise(resolve=>setTimeout(resolve,5));
    const jwt='header.'+Buffer.from(JSON.stringify({exp:Math.floor((clock+120000)/1000),revision:brokerCalls})).toString('base64url')+'.signature';
    return new Response(JSON.stringify({accessToken:jwt,chatgptAccountId:'provider-account'}));
  };
  t.after(()=>{global.fetch=originalFetch;Date.now=originalNow;for(const key of Object.keys(process.env))if(!(key in originalEnv))delete process.env[key];Object.assign(process.env,originalEnv);});
  const {readCustomerDevelopmentCodexAuthTokens:read}=require(outfile);
  await t.test('initial access-only bootstrap; healthy repeated reads do not call token broker',async()=>{
    const first=await read('session');for(let index=0;index<5;index++)assert.deepEqual(await read('session'),first);
    assert.equal(brokerCalls,1);assert.equal(refreshCalls,0);
  });
  await t.test('expiry joins concurrent reads into one broker exchange',async()=>{
    clock+=130000;
    const results=await Promise.all(Array.from({length:10},()=>read('session')));
    assert.equal(brokerCalls,2);assert.ok(results.every(value=>value.accessToken===results[0].accessToken));
  });
  await t.test('provider rejection refreshes once and preserves the native account',async()=>{
    await Promise.all(Array.from({length:10},()=>read('session',{expectedAccountId:'provider-account'})));
    assert.equal(brokerCalls,3);assert.equal(refreshCalls,1);
    await assert.rejects(read('session',{expectedAccountId:'foreign-account'}),/unavailable/);
  });
  await t.test('local revocation denies cached tokens before another broker call',async()=>{
    await read('session');const count=brokerCalls;revoked=true;
    await assert.rejects(read('session'),/unavailable/);assert.equal(brokerCalls,count);
    revoked=false;await read('session');assert.equal(brokerCalls,count+1);
  });
  await t.test('a changed private connection cannot use cached authorization',async()=>{
    const count=brokerCalls;write('customer-model-transport.json',{unexpected:true});
    await assert.rejects(read('session'),/unavailable/);assert.equal(brokerCalls,count);
  });
});
