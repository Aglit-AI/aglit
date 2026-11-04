'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),{PassThrough}=require('node:stream');
const relay=require('../deploy/windows-source-read-relay.cjs');
const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'aglit-relay-')));fs.chmodSync(root,0o700);const socket=path.join(root,'broker.sock');
const args=['api','--include','repos/Aglit-AI/monorepo/git/ref/heads/master'];let calls=0,invalidResponse=false;
const body='HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n{"fixed":"source"}';
const server=net.createServer(c=>{let input='';c.on('error',()=>{});c.on('data',b=>{input+=b;if(!input.endsWith('\n'))return;calls++;assert.deepEqual(JSON.parse(input),args);c.end(JSON.stringify(invalidResponse?{status:0,stdout:body,stderr:'',extra:true}:{status:0,stdout:body,stderr:''})+'\n');});});
function fixture(){const input=new PassThrough(),output=new PassThrough();let text='';output.on('data',b=>text+=b);const done=relay.serveBroker(input,output,socket);done.catch(()=>{});return {input,output,done,text:()=>text};}
(async()=>{try{await new Promise(r=>server.listen(socket,r));fs.chmodSync(socket,0o600);
 const f=fixture();f.input.write(JSON.stringify(args)+'\n');await new Promise((resolve,reject)=>{f.output.once('data',resolve);f.done.catch(reject);});assert.equal(JSON.parse(f.text()).stdout,body);f.input.end();await f.done;assert.equal(calls,1);
 for(const bad of [JSON.stringify(['api','repos/other/repo/git/ref/heads/master'])+'\n',JSON.stringify(args)+'\n'+JSON.stringify(args)+'\n','['+'x'.repeat(16385)]){const before=calls,f=fixture();f.input.end(bad);await assert.rejects(f.done);assert.equal(calls,before);}
 const truncated=fixture();truncated.input.end('["api"');await assert.rejects(truncated.done);
 invalidResponse=true;const malformed=fixture();malformed.input.end(JSON.stringify(args)+'\n');await assert.rejects(malformed.done);invalidResponse=false;
 for(const v of ['\\\\.\\pipe\\name','aglit-source-'+'a'.repeat(31),'aglit-source-'+'A'.repeat(32),'aglit-source-'+'a'.repeat(32)+'-request'])assert.throws(()=>relay.pipeName(v));
 const vm=require('node:vm'),{createRequire}=require('node:module'),moduleFile=path.resolve(__dirname,'../deploy/windows-source-read-relay.cjs'),loaded={exports:{}},timers=new Map();
 vm.runInNewContext(fs.readFileSync(moduleFile,'utf8'),{module:loaded,exports:loaded.exports,require:createRequire(moduleFile),process,Buffer,TextDecoder,console,setTimeout:(fn,ms)=>{const t=setTimeout(fn,ms);timers.set(t,ms);return t;},clearTimeout:t=>{timers.delete(t);clearTimeout(t);}});
 const idleInput=new PassThrough(),idleOutput=new PassThrough();idleOutput.resume();const idle=loaded.exports.serveBroker(idleInput,idleOutput,socket);assert.deepEqual([...timers.values()],[30*60000],'idle has absolute lifetime only');
 const frame=JSON.stringify(args)+'\n';idleInput.write(frame.slice(0,5));assert.ok([...timers.values()].includes(45000),'partial request starts deadline');
 const completed=new Promise(resolve=>idleOutput.once('data',resolve));idleInput.write(frame.slice(5));await completed;await new Promise(resolve=>setImmediate(resolve));assert.deepEqual([...timers.values()],[30*60000],'completed request returns to healthy idle');idleInput.end();await idle;assert.equal(timers.size,0);
 for(const mode of ['serve','upstream','request']){const command=relay.command(mode,'aglit-source-'+'a'.repeat(32));assert.ok(command.args.at(-1).length+command.program.length+128<32767);assert.equal(Buffer.from(command.args.at(-1),'base64').toString('utf16le'),relay.powershell(mode,'aglit-source-'+'a'.repeat(32)));}
 assert.equal(relay.pipeName('aglit-source-'+'a'.repeat(32)),'aglit-source-'+'a'.repeat(32));assert.throws(()=>relay.response({status:0,stdout:'',stderr:'',extra:true}));
 console.log('PASS real owner-private Unix broker roundtrip through relay framing; raw HTTP preserved; other-repo, multiple/truncated/oversized frames, malformed response and invalid pipe names rejected. Native Windows ACL/peer acceptance still required.');
 }finally{await new Promise(r=>server.close(r));fs.rmSync(root,{recursive:true,force:true});}})().catch(e=>{console.error(e);process.exitCode=1;});
