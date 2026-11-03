'use strict';
// A fixed GitHub API transport, never a Git executable/credential replacement.
// Local object custody, relevance, gates and native admission remain independent.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const schema=require('./package-source-read-transport.schema.json');
const need=value=>{if(!value)throw Error('Original owner source read unavailable');};
const route='repos/Aglit-AI/monorepo/git/ref/heads/master';
function validate(value){
  need(value&&typeof value==='object'&&!Array.isArray(value)&&value.kind===schema.properties.kind.const);
  if(Object.hasOwn(value,'pipe'))need(Object.keys(value).sort().join(',')==='kind,pipe'&&typeof value.pipe==='string'&&new RegExp(schema.properties.pipe.pattern).test(value.pipe));
  else need(Object.keys(value).sort().join(',')==='kind,socket'&&typeof value.socket==='string'&&value.socket.length<=99&&Buffer.byteLength(value.socket)<100&&
    /^\/[^\x00-\x1f\x7f]+$/.test(value.socket)&&path.normalize(value.socket)===value.socket);
  return value;
}
function privateSocket(socket){
  need(typeof process.getuid==='function'&&process.platform!=='win32');
  const parent=path.dirname(socket),p=fs.lstatSync(parent,{bigint:true}),s=fs.lstatSync(socket,{bigint:true});
  need(fs.realpathSync(parent)===parent&&p.isDirectory()&&!p.isSymbolicLink()&&p.uid===BigInt(process.getuid())&&!(p.mode&0o077n)&&
    s.isSocket()&&!s.isSymbolicLink()&&s.uid===p.uid&&!(s.mode&0o077n));
  return [p.dev,p.ino,p.mode,p.uid,p.gid,s.dev,s.ino,s.mode,s.uid,s.gid,s.ctimeNs].map(String).join(':');
}
function parseResponse(raw,now=Date.now()){
  need(typeof raw==='string'&&Buffer.byteLength(raw)<=16384);
  const split=raw.search(/\r?\n\r?\n/);need(split>0);
  const head=raw.slice(0,split).split(/\r?\n/),body=raw.slice(split).replace(/^\r?\n\r?\n/,'');
  need(/^HTTP\/(?:1\.1|2(?:\.0)?) 200(?: OK)?$/.test(head.shift()));
  const headers=new Map();for(const line of head){const at=line.indexOf(':');need(at>0);const key=line.slice(0,at).toLowerCase(),value=line.slice(at+1).trim();
    if(['date','age','content-type'].includes(key)){need(!headers.has(key));headers.set(key,value);}}
  const date=Date.parse(headers.get('date'));need(Number.isFinite(date)&&date<=now+5000&&now-date<=30000&&
    (!headers.has('age')||headers.get('age')==='0')&&/^application\/json(?:\s*;|$)/i.test(headers.get('content-type')||''));
  // Reject duplicate JSON keys rather than interpreting a replacement SHA/ref.
  const stack=[];for(const token of body.match(/"(?:[^"\\]|\\.)*"|[{}\[\]:,]/g)||[]){
    if(token==='{')stack.push({object:true,next:true,keys:new Set()});else if(token==='[')stack.push({object:false});
    else if(token==='}'||token===']')stack.pop();else if(token===','){if(stack.at(-1)?.object)stack.at(-1).next=true;}
    else if(token.startsWith('"')&&stack.at(-1)?.object&&stack.at(-1).next){const item=stack.at(-1),key=JSON.parse(token);need(!item.keys.has(key));item.keys.add(key);item.next=false;}}
  const v=JSON.parse(body),repo='https://api.github.com/repos/Aglit-AI/monorepo/git/';
  need(v&&Object.keys(v).every(key=>['ref','node_id','url','object'].includes(key))&&v.ref==='refs/heads/master'&&v.url===repo+'refs/heads/master'&&
    (!Object.hasOwn(v,'node_id')||typeof v.node_id==='string'&&v.node_id.length<=256)&&v.object&&
    Object.keys(v.object).sort().join(',')==='sha,type,url'&&v.object.type==='commit'&&/^[a-f0-9]{40}$/.test(v.object.sha)&&v.object.url===repo+'commits/'+v.object.sha);
  return v.object.sha;
}
function observe(directory,branch,transport){
  validate(transport);need(branch==='master');
  const origin=cp.execFileSync('git',['remote','get-url','origin'],{cwd:directory,encoding:'utf8',timeout:10000}).trim();
  need(['git@github.com:Aglit-AI/monorepo.git','ssh://git@github.com/Aglit-AI/monorepo.git','https://github.com/Aglit-AI/monorepo.git'].includes(origin));
  if(transport.pipe!==undefined){
    need(process.platform==='win32');
    // The fixed native relay verifies original SID, private pipe ACL and peer
    // custody. A prefix selects that endpoint; it never supplies authority.
    const result=require('./windows-source-read-relay.cjs').requestSync(transport.pipe,['api','--include',route]);
    need(result&&Object.keys(result).sort().join(',')==='status,stderr,stdout'&&result.status===0&&typeof result.stdout==='string'&&
      typeof result.stderr==='string'&&Buffer.byteLength(result.stdout)<=16384&&Buffer.byteLength(result.stderr)<=16384);
    return parseResponse(result.stdout);
  }
  const before=privateSocket(transport.socket),entry=path.join(__dirname,'github-source-read-bridge.cjs'),s=fs.lstatSync(entry,{bigint:true});
  const entryStamp=s=>[s.dev,s.ino,s.size,s.mode,s.uid,s.gid,s.nlink,s.mtimeNs,s.ctimeNs].map(String).join(':');
  need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&s.uid===BigInt(process.getuid())&&!(s.mode&0o022n)&&fs.realpathSync(entry)===entry);
  const result=cp.execFileSync(process.execPath,[entry,'--request',transport.socket,'api','--include',route],{
    encoding:'utf8',timeout:45000,maxBuffer:16384,stdio:['ignore','pipe','pipe'],env:process.env,
  });
  need(privateSocket(transport.socket)===before&&entryStamp(fs.lstatSync(entry,{bigint:true}))===entryStamp(s));
  return parseResponse(result);
}
function localCommit(directory,sha){
  need(/^[a-f0-9]{40}$/.test(sha));
  cp.execFileSync('git',['cat-file','-e',sha+'^{commit}'],{cwd:directory,timeout:10000,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'}});
}
function admissionHead(directory,branch,transport,expected,admitted){
  try {
    need(/^[a-f0-9]{40}$/.test(expected)&&admitted===expected);
    const current=observe(directory,branch,transport);need(current===expected);return current;
  } catch {
    throw Object.assign(Error('Original owner source changed or became unavailable before native admission'),{code:'PACKAGE_SOURCE_READ_REFUSED'});
  }
}
module.exports={validate,parseResponse,observe,localCommit,admissionHead};
