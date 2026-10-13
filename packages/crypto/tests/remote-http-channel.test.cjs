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
 const error=await decodeRemoteHttpResponse(json({reason:'invalid_session'},401),config);assert.equal(error.status,401);
});
test('binary body is available only after authenticated binding',async()=>{
 const response=await decodeRemoteHttpResponse(json(encrypt(bindRemoteResponse({_binary:true,encoding:'base64',data:btoa('synthetic-file'),contentType:'text/plain'},nonce))),config);
 assert.equal(await response.text(),'synthetic-file');assert.equal(response.headers.get('content-type'),'text/plain');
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
