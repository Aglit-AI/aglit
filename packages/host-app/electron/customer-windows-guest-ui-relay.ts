/** Fixed guest-side program. Runs once through an existing authenticated native
 * guest transport. It cannot open host sockets, arbitrary destinations or tools.
 * Each channel is a byte stream to the existing guest-local product server. */
export const customerWindowsGuestUiRelay = String.raw`
'use strict';
const net=require('node:net'),fs=require('node:fs'),path=require('node:path');
const channels=new Map();let pending='',ended=false,queued=0,scope=null,expiresAt=Date.now()+15*60*1000;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const ownerKeys='enrollmentRevision,guestHardwareId,guestSid,hostBinding,installationId,kind,vmId';
const markerPath=path.join(process.env.LOCALAPPDATA,'Aglit Customer Guest','profile','native-local-owner.json');
function assertScope(){const st=fs.lstatSync(markerPath);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>4096)throw Error();const owner=JSON.parse(fs.readFileSync(markerPath,'utf8'));if(!owner||Object.keys(owner).sort().join(',')!==ownerKeys||Object.keys(scope).some(k=>owner[k]!==scope[k]))throw Error();}
function stop(){if(ended)return;ended=true;for(const s of channels.values())s.destroy();channels.clear();process.stdin.destroy();process.stdout.end();}
function send(v){if(ended)return;const line=JSON.stringify(v)+'\n';queued+=Buffer.byteLength(line);if(queued>8*1024*1024){stop();return;}const ok=process.stdout.write(line,()=>{queued-=Buffer.byteLength(line);});if(!ok)for(const s of channels.values())s.pause();}
process.stdout.on('drain',()=>{for(const s of channels.values())if(!s.aglitPaused)s.resume();});
process.stdout.on('error',stop);process.stdin.on('error',stop);process.stdin.on('end',stop);
function frame(v){
 if(!scope){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!==ownerKeys||v.kind!=='customer-windows-local-guest-owner-v1'||!uuid.test(v.installationId)||!uuid.test(v.guestHardwareId)||!uuid.test(v.enrollmentRevision)||v.vmId!=='aglit-'+v.guestHardwareId||! /^customer-windows:[a-f0-9]{64}$/.test(v.hostBinding)||! /^S-1-5-21-(\d+-){3}\d+$/.test(v.guestSid))throw Error();scope=Object.freeze(v);assertScope();return;}
 if(!v||typeof v!=='object'||Array.isArray(v)||!uuid.test(v.channel)||!['open','data','end','close','pause','resume','renew-lease'].includes(v.kind)||Object.keys(v).sort().join(',')!==(v.kind==='data'?'channel,data,kind':'channel,kind'))throw Error();
 if(v.kind==='renew-lease'){if(Date.now()>=expiresAt)throw Error();assertScope();expiresAt=Date.now()+15*60*1000;send({kind:'renewed',channel:v.channel});return;}
 let s=channels.get(v.channel);
 if(v.kind==='open'){
  assertScope();
  if(s||channels.size>=32)throw Error();
  s=net.connect({host:'127.0.0.1',port:49117,allowHalfOpen:true});channels.set(v.channel,s);s.setNoDelay(true);
  s.on('connect',()=>send({kind:'opened',channel:v.channel}));
  s.on('data',b=>{for(let i=0;i<b.length;i+=32768)send({kind:'data',channel:v.channel,data:b.subarray(i,i+32768).toString('base64')});});
  s.on('end',()=>send({kind:'end',channel:v.channel}));
  s.on('error',()=>s.destroy());s.on('close',()=>{channels.delete(v.channel);send({kind:'close',channel:v.channel});});return;
 }
 // A close can cross a final in-flight pause/resume; ignore only closed channels.
 if(!s)return;
 if(v.kind==='data'){
  if(typeof v.data!=='string'||v.data.length>43692||! /^[A-Za-z0-9+/]+={0,2}$/.test(v.data))throw Error();
  const b=Buffer.from(v.data,'base64');if(b.length>32768||b.toString('base64')!==v.data)throw Error();
  if(s.writableLength+b.length>1024*1024)throw Error();s.write(b);return;
 }
 if(v.kind==='pause'){s.aglitPaused=true;s.pause();}else if(v.kind==='resume'){s.aglitPaused=false;if(!process.stdout.writableNeedDrain)s.resume();}else if(v.kind==='end')s.end();else s.destroy();
}
process.stdin.setEncoding('utf8');process.stdin.on('data',chunk=>{
 try{pending+=chunk;if(pending.length>65536&&!pending.includes('\n'))throw Error();let at;while((at=pending.indexOf('\n'))>=0){if(at>65536)throw Error();const line=pending.slice(0,at);pending=pending.slice(at+1);frame(JSON.parse(line));}if(pending.length>65536)throw Error();}catch{stop();}
});
// Revoke existing long-lived streams too when the original local enrollment
// disappears/changes. This is a local file assertion, not another guest process.
setInterval(()=>{try{if(scope)assertScope();}catch{stop();}},5000).unref();
// Native transport loss cannot leave an unbounded guest helper behind.
// Only the admitted native host's explicit renewal extends this deadline.
// Ordinary traffic cannot keep an orphaned helper alive.
setInterval(()=>{if(Date.now()>=expiresAt)stop();},1000).unref();
`;
