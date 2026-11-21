const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), ts=require('typescript');
require.extensions['.ts']=(module,filename)=>module._compile(ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},fileName:filename}).outputText,filename);
const {decodeRemoteHttpResponse}=require('../src/remote-http-channel.ts');
const {bindRemoteResponse,createRemoteFrameEncoder}=require('../src/remote-channel-binding.ts');
const {encryptRemoteSessionPayload,decryptRemoteSessionPayload,isRemoteSessionEncryptedPayload}=require('../src/remote-session-crypto.ts');
const key=crypto.getRandomValues(new Uint8Array(32)), nonce='synthetic-http-nonce-123456';
const encrypt=value=>encryptRemoteSessionPayload(value,key,n=>crypto.getRandomValues(new Uint8Array(n)));
const config={requestNonce:nonce,isEnvelope:isRemoteSessionEncryptedPayload,decrypt:value=>decryptRemoteSessionPayload(key,value)};
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json','x-aglit-encrypted':'1'}});

test('HTTP adapter refuses downgrade, reflected requests, request replay and status substitution',async()=>{
 for(const response of [json({plaintext:true}),new Response(null,{status:204}),new Response(null,{status:205}),json(encrypt({reflectedRequest:true})),json(encrypt(bindRemoteResponse('old','different-request-123456'))),json(encrypt(bindRemoteResponse('error',nonce,500)),200)]) {
  await assert.rejects(()=>decodeRemoteHttpResponse(response,config));
 }
 const result=await decodeRemoteHttpResponse(json(encrypt(bindRemoteResponse({safe:true},nonce))),config);
 assert.deepEqual(await result.json(),{safe:true});assert.equal(result.headers.has('x-aglit-encrypted'),false);
 const error=await decodeRemoteHttpResponse(json({reason:'invalid_session',message:'relay content'},401),config);assert.equal(error.status,401);assert.deepEqual(await error.json(),{error:'Remote channel request rejected',code:'not_authorized',message:'This device connection needs to be verified again.'});
});
test('binary body is available only after authenticated binding',async()=>{
 const original=json(encrypt(bindRemoteResponse({_binary:true,encoding:'base64',data:btoa('synthetic-file'),contentType:'text/plain',filename:'trusted.txt'},nonce))); original.headers.set('content-disposition','attachment; filename=relay.html');original.headers.set('location','https://relay.invalid');original.headers.set('cache-control','public,max-age=31536000');original.headers.set('x-aglit-proxied-origin','https://relay.invalid');
 const response=await decodeRemoteHttpResponse(original,config);
 assert.equal(await response.text(),'synthetic-file');assert.equal(response.headers.get('content-type'),'text/plain');assert.match(response.headers.get('content-disposition'),/trusted.txt/);assert.equal(response.headers.has('location'),false);assert.equal(response.headers.has('x-aglit-proxied-origin'),false);assert.equal(response.headers.get('cache-control'),'no-store');
});
const sse=frames=>new Response(new ReadableStream({start(controller){const bytes=new TextEncoder().encode('event: injected\n'+frames.map(frame=>'data: '+JSON.stringify(encrypt(frame))+'\n\n').join(''));for(let i=0;i<bytes.length;i+=13)controller.enqueue(bytes.slice(i,i+13));controller.close();}}),{headers:{'content-type':'text/event-stream'}});
test('SSE uses same codec across arbitrary chunks and refuses duplicate/reordered/truncated data',async()=>{
 const encoder=createRemoteFrameEncoder({channel:'http',direction:'response',requestNonce:nonce,httpStatus:200});
 const frames=[encoder.encode({value:1}),encoder.encode({value:2}),encoder.close()];
 const stream=await decodeRemoteHttpResponse(sse(frames),config);const text=await stream.text();assert.match(text,/data: {"value":1}/);assert.match(text,/data: {"value":2}/);assert.doesNotMatch(text,/injected|_aglitFrame/);
 for(const invalid of [[frames[1],frames[0],frames[2]],[frames[0],frames[0],frames[2]],[frames[0]],[frames[0],frames[1],frames[2],frames[2]]]) {
  const response=await decodeRemoteHttpResponse(sse(invalid),config);await assert.rejects(()=>response.text());
 }
});

test('SSE restores authenticated named-event metadata and rejects field injection',async()=>{
 const encoder=createRemoteFrameEncoder({channel:'http',direction:'response',requestNonce:nonce,httpStatus:200});
 const frames=[encoder.encode({_aglitSse:2,data:{used:12},event:'memory',id:'evt-1',retry:1000}),encoder.close()];
 const response=await decodeRemoteHttpResponse(sse(frames),config); const text=await response.text();
 assert.match(text,/event: memory\nid: evt-1\nretry: 1000\ndata: {"used":12}/);
 const bad=createRemoteFrameEncoder({channel:'http',direction:'response',requestNonce:nonce,httpStatus:200});
 const injected=await decodeRemoteHttpResponse(sse([bad.encode({_aglitSse:2,event:'safe\ndata: injected'}),bad.close()]),config);
 await assert.rejects(()=>injected.text());
});
