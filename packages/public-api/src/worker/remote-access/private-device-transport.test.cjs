const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),vm=require('vm'),{transformSync}=require('esbuild');
function fixture(fail=false){
 const calls=[],module={exports:{}};
 const fetch=async(request,options)=>{calls.push({url:request.url,method:request.method,body:await request.text(),header:request.headers.get('x-fixture'),redirect:request.redirect,signal:options?.signal});if(fail)throw Error('local unavailable');return new Response('ok');};
 vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname,'private-device-transport.ts'),'utf8'),{loader:'ts',format:'cjs'}).code,{module,exports:module.exports,fetch,Request,Response,Headers,URL,Error});
 return {run:module.exports.fetchDeviceRequest,calls};
}
const env=()=>({ENVIRONMENT:'development',AGLIT_DEVICE_TRANSPORT:'public',DEV_REMOTE_ACCESS_DEVICE_ID:'device-a',DEV_REMOTE_ACCESS_ORIGIN:'http://127.0.0.1:58818',AGLIT_DEV_TAILSCALE_ORIGINS:{'device-a':'https://agle.tailfixture.ts.net:8446','device-b':'https://brian.tailfixture.ts.net:8446'}});
test('the explicitly selected original Dev loopback preserves encrypted bytes, headers and cancellation',async()=>{
 const f=fixture(),controller=new AbortController();
 await f.run(env(),'device-a',new Request('http://127.0.0.1:58818/remote-access/api/auth/bootstrap?fixture=1',{method:'POST',body:'encrypted-fixture',headers:{'x-fixture':'admitted'},redirect:'manual'}),{signal:controller.signal});
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].url,'http://127.0.0.1:58818/remote-access/api/auth/bootstrap?fixture=1');
 assert.equal(f.calls[0].method,'POST');assert.equal(f.calls[0].body,'encrypted-fixture');assert.equal(f.calls[0].header,'admitted');assert.equal(f.calls[0].signal,controller.signal);assert.equal(f.calls[0].redirect,'manual');
});
test('a failed local Dev route is never retried against another origin',async()=>{
 const f=fixture(true);await assert.rejects(f.run(env(),'device-a',new Request('http://127.0.0.1:58818/remote-access/api/auth')),/local unavailable/);assert.equal(f.calls.length,1);
 assert.equal(new URL(f.calls[0].url).origin,'http://127.0.0.1:58818');
});
for(const [name,device,url,override,expected]of[
 ['another device','device-b','http://127.0.0.1:58818/remote-access/api/auth',{},'https://brian.tailfixture.ts.net:8446'],
 ['another local port','device-a','http://127.0.0.1:59999/remote-access/api/auth',{},'https://agle.tailfixture.ts.net:8446'],
 ['staging','device-a','http://127.0.0.1:58818/remote-access/api/auth',{ENVIRONMENT:'staging'},'https://agle.tailfixture.ts.net:8446'],
 ['non-loopback configuration','device-a','http://example.invalid:58818/remote-access/api/auth',{DEV_REMOTE_ACCESS_ORIGIN:'http://example.invalid:58818'},'https://agle.tailfixture.ts.net:8446'],
 ['configuration with a path','device-a','http://127.0.0.1:58818/remote-access/api/auth',{DEV_REMOTE_ACCESS_ORIGIN:'http://127.0.0.1:58818/other'},'https://agle.tailfixture.ts.net:8446'],
])test(name+' retains its existing transport',async()=>{const f=fixture();await f.run({...env(),...override},device,new Request(url));assert.equal(new URL(f.calls[0].url).origin,expected);});
test('production still uses its admitted private binding',async()=>{
 const f=fixture(),seen=[];const prod={...env(),ENVIRONMENT:'production',AGLIT_DEVICE_TRANSPORT:'private',AGLIT_PRIVATE_DEVICE_PORTS:{'device-a':49118},DEVICE_VPC_DEVICE_A:{fetch:async request=>{seen.push(request.url);return new Response('ok');}}};
 await f.run(prod,'device-a',new Request('http://127.0.0.1:58818/remote-access/api/auth'));
 assert.equal(f.calls.length,0);assert.equal(new URL(seen[0]).port,'49118');
});
test('self-hosted reverse relay keeps precedence',async()=>{
 const f=fixture(),seen=[];await f.run({...env(),AGLIT_DEPLOYMENT_MODE:'self-hosted',AGLIT_REVERSE_RELAY:{fetch:async request=>{seen.push(request.url);return new Response('ok');}}},'device-a',new Request('http://127.0.0.1:58818/remote-access/api/auth'));
 assert.equal(f.calls.length,0);assert.equal(new URL(seen[0]).hostname,'relay.internal');
});
