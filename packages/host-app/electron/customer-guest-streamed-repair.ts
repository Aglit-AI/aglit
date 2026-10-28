/// <reference path="./customer-python-source.d.ts" />
import receiver from './customer-guest-streamed-repair.py';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createInflateRaw} from 'node:zlib';
import {finished} from 'node:stream/promises';
import {inventory,crcTable,type Member} from './customer-host-generation-zip';

type Entry={path:string;kind:'directory'|'file'|'link';mode:number;bytes:number;sha256:string|null;blocks:string[]|null;target:string|null};
type Owner=Readonly<{installationId:string;hostBinding:string;vmId:string;enrollmentRevision:string}>;
const quote=(value:string)=>"'"+value.replace(/'/g,"'\\''")+"'";
const unavailable=()=>Error('Original admitted incremental guest repair unavailable');
const oldInventory=String.raw`import os,sys,json,hashlib,stat
from pathlib import Path
root=Path.home()/'Library/Application Support/Aglit Customer Guest/Aglit AI.app'
rows=json.loads(sys.stdin.buffer.read(4194305))
if not isinstance(rows,list) or len(rows)>150000: raise RuntimeError('Bounded original app inventory required')
out={}
for name in rows:
 if not isinstance(name,str) or not name or name.startswith('/') or any(p in ['','.','..'] for p in name.split('/')): raise RuntimeError('Closed original app path required')
 p=root/name
 try:
  s=p.lstat()
  if p.is_symlink(): out[name]=hashlib.sha256(os.readlink(p).encode()).hexdigest();continue
  if not stat.S_ISREG(s.st_mode) or s.st_uid!=os.getuid() or s.st_nlink!=1 or not str(p.resolve()).startswith(str(root)+'/'): continue
  fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW)
  try:
   before=os.fstat(fd);h=hashlib.sha256()
   while True:
    b=os.read(fd,1048576)
    if not b:break
    h.update(b)
   after=os.fstat(fd);current=p.lstat();stamp=lambda s:(s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
   if stamp(before)!=stamp(after) or stamp(after)!=stamp(current):raise RuntimeError('Original app changed')
   out[name]=h.hexdigest()
  finally:os.close(fd)
 except FileNotFoundError:pass
print(json.dumps(out))
`;

/** Stage only a private APFS clone. Activation remains in the existing exact
 * publisher verification, original-owner/idle guard and rollback transaction. */
export async function stageStreamedCustomerGuestRepair(deps:{
  archive:string;sha256:string;owner:Owner;sshArgs:readonly string[];destination:string;
  preflight:string;assertLive():Promise<void>;signal:AbortSignal;
}):Promise<void>{
  const {archive,sha256,owner,sshArgs,destination,preflight,assertLive,signal}=deps;
  await assertLive();signal.throwIfAborted();
  const fd=fs.openSync(archive,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),initial=fs.fstatSync(fd);
  const unchanged=()=>{const after=fs.fstatSync(fd),named=fs.lstatSync(archive);
    if(initial.dev!==after.dev||initial.ino!==after.ino||initial.size!==after.size||initial.mtimeMs!==after.mtimeMs||initial.ctimeMs!==after.ctimeMs||initial.uid!==after.uid||initial.mode!==after.mode||after.nlink!==1||named.dev!==after.dev||named.ino!==after.ino)throw unavailable();};
  const stream=(start:number,end:number)=>{
    unchanged();
    // Destroying a ReadStream closes its descriptor even with autoClose:false.
    // Each reader therefore owns a separate checked descriptor; the admission
    // descriptor remains held for ZIP inventory and all later identity checks.
    const reader=fs.openSync(archive,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    try{
      const current=fs.fstatSync(reader);
      if(current.dev!==initial.dev||current.ino!==initial.ino||current.size!==initial.size||current.mtimeMs!==initial.mtimeMs||
        current.ctimeMs!==initial.ctimeMs||current.uid!==initial.uid||current.mode!==initial.mode||current.nlink!==1)throw unavailable();
      return fs.createReadStream(archive,{fd:reader,autoClose:true,start,end});
    }catch(error){fs.closeSync(reader);throw error;}
  };
  const command=(program:string)=>preflight+'\n/usr/bin/python3 -I -c '+quote(program);
  const request=async(program:string,input:Buffer,maximum:number)=>new Promise<Buffer>((resolve,reject)=>{
    const child=spawn('/usr/bin/ssh',[...sshArgs,destination,command(program)],{stdio:['pipe','pipe','ignore'],signal});
    let output=Buffer.alloc(0),failed=false;const timer=setTimeout(()=>child.kill('SIGKILL'),120000);
    child.stdout.on('data',bytes=>{output=Buffer.concat([output,bytes]);if(output.length>maximum){failed=true;child.kill('SIGKILL')}});
    child.stdin.on('error',()=>{failed=true;child.kill()});child.stdin.end(input);
    child.once('error',()=>{failed=true});
    child.once('close',code=>{clearTimeout(timer);code===0&&!failed&&output.length<=maximum?resolve(output):reject(unavailable())});
  });
  const chunks=async function*(member:Member){
    if(member.size===0){unchanged();return;}
    const source=stream(member.data,member.data+member.compressed-1);
    const decoded=member.method===8?source.pipe(createInflateRaw()):source;
    const fail=(error:Error)=>decoded.destroy(error);if(decoded!==source)source.on('error',fail);
    let produced=0;
    try{for await(const chunk of decoded){signal.throwIfAborted();produced+=chunk.length;if(produced>member.size)throw unavailable();yield Buffer.from(chunk);}if(produced!==member.size)throw unavailable();}
    finally{source.destroy();decoded.destroy();await Promise.allSettled([finished(source,{cleanup:true}),...(decoded===source?[]:[finished(decoded,{cleanup:true})])]);source.removeListener('error',fail);}
    unchanged();
  };
  try{
    if(!initial.isFile()||initial.size<1||initial.size>16*1024**3||initial.nlink!==1||![0,process.getuid?.()].includes(initial.uid)||initial.mode&0o022||!/^[a-f0-9]{64}$/.test(sha256))throw unavailable();
    const archiveHash=createHash('sha256');
    for await(const b of stream(0,initial.size-1)){signal.throwIfAborted();archiveHash.update(b);}
    unchanged();if(archiveHash.digest('hex')!==sha256)throw unavailable();
    const members=inventory(fd,initial.size).filter(m=>m.name!=='Aglit AI.app');
    const names=members.filter(m=>!m.directory).map(m=>m.name.slice('Aglit AI.app/'.length));
    const namesJson=Buffer.from(JSON.stringify(names));if(namesJson.length>4194304)throw unavailable();
    const admittedNames=new Set(names);
    const old=JSON.parse((await request(oldInventory,namesJson,4*1024**2)).toString('utf8')) as Record<string,string>;
    if(!old||typeof old!=='object'||Array.isArray(old)||Object.entries(old).some(([name,value])=>!admittedNames.has(name)||typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value)))throw unavailable();
    const entries:Entry[]=[];const changed=new Map<string,Member>();
    for(const member of members){
      const entry:Entry={path:member.name.slice('Aglit AI.app/'.length),kind:member.directory?'directory':member.link?'link':'file',mode:member.mode&0o777|| (member.directory?0o755:0o644),bytes:member.size,sha256:null,blocks:null,target:null};
      if(!member.directory){
        const digest=createHash('sha256'),blocks:string[]=[],link:Buffer[]=[];let pending=Buffer.alloc(0),size=0,crc=0xffffffff;
        for await(const chunk of chunks(member)){
          size+=chunk.length;if(size>member.size)throw unavailable();digest.update(chunk);
          for(const byte of chunk)crc=crcTable[(crc^byte)&255]^(crc>>>8);
          if(member.link)link.push(chunk);else{
            pending=Buffer.concat([pending,chunk]);
            while(pending.length>=4096){blocks.push(createHash('sha256').update(pending.subarray(0,4096)).digest('hex'));pending=pending.subarray(4096);}
          }
        }
        if(pending.length)blocks.push(createHash('sha256').update(pending).digest('hex'));
        if(size!==member.size||((crc^0xffffffff)>>>0)!==member.crc)throw unavailable();
        entry.sha256=digest.digest('hex');
        if(member.link){entry.target=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(link));}
        else if(old[entry.path]!==entry.sha256){entry.blocks=blocks;changed.set(entry.path,member);}
      }
      entries.push(entry);
    }
    const header=Buffer.from(JSON.stringify({kind:'aglit-customer-guest-streamed-repair-v1',archiveSha256:sha256,owner,entries})+'\n');
    if(header.length>32*1024**2)throw unavailable();
    await assertLive();unchanged();signal.throwIfAborted();
    await new Promise<void>((resolve,reject)=>{
      const child=spawn('/usr/bin/ssh',[...sshArgs,destination,command(receiver)],{stdio:['pipe','pipe','ignore'],signal});
      let output='',sending=false,sendFailed=false,closed=false,sender:Promise<void>|undefined,headerWrite:Promise<void>|undefined;
      const timer=setTimeout(()=>child.kill('SIGKILL'),300000);
      const write=(b:Buffer)=>new Promise<void>((done,fail)=>child.stdin.write(b,error=>error?fail(error):done()));
      const send=async()=>{try{
        for(const entry of entries){const member=changed.get(entry.path);if(!member)continue;
          const hash=createHash('sha256');let size=0;
          for await(const chunk of chunks(member)){hash.update(chunk);size+=chunk.length;await write(chunk);}
          if(size!==entry.bytes||hash.digest('hex')!==entry.sha256)throw unavailable();
        }
        unchanged();await assertLive();child.stdin.end();
      }catch{sendFailed=true;child.stdin.destroy();if(!closed)child.kill();}};
      child.stdout.on('data',bytes=>{output+=bytes;if(output.length>4096){sendFailed=true;child.kill();return;}
        if(!sending&&output.includes('{"state":"ready"}\n')){sending=true;sender=send();}});
      child.stdin.on('error',()=>{sendFailed=true;if(!closed)child.kill()});
      child.once('error',()=>{sendFailed=true});
      child.once('close',code=>{closed=true;child.stdin.destroy();void (async()=>{await Promise.allSettled([sender,headerWrite]);clearTimeout(timer);code===0&&sending&&!sendFailed&&output==='{"state":"ready"}\n{"state":"staged"}\n'?resolve():reject(output.includes('\"phase\":\"storage\"')?Error('Mini computer disk space is insufficient for installation'):unavailable())})();});
      headerWrite=write(header).catch(()=>{sendFailed=true;if(!closed)child.kill()});
    });
    unchanged();await assertLive();
  }finally{fs.closeSync(fd);}
}
