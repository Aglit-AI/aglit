import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createInflateRaw} from 'node:zlib';
import {Writable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {inventory,crcTable,type Member} from './customer-host-generation-zip';

export interface CustomerGuestArchiveIdentity {
  executable: string;
  executableSha256: string;
  asarSha256: string;
  resourcesSha256: string;
  expandedBytes: number;
  archiveBytes: number;
}

/** Read and hash one held publisher archive. Comparing its signed seal,
 * ASAR and executable lets reconnect verify the exact publisher payload without
 * unpacking a second app in the guest. No archive path is extracted on the Host. */
export async function customerGuestArchiveIdentity(file:string,expectedSha256:string):Promise<Readonly<CustomerGuestArchiveIdentity>> {
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  const original=fs.fstatSync(fd);
  const denied=()=>Error('Customer guest archive identity unavailable');
  const unchanged=()=>{const current=fs.fstatSync(fd),named=fs.lstatSync(file);
    if(current.dev!==original.dev||current.ino!==original.ino||current.size!==original.size||
      current.mtimeMs!==original.mtimeMs||current.ctimeMs!==original.ctimeMs||current.uid!==original.uid||
      current.mode!==original.mode||current.nlink!==1||named.dev!==current.dev||named.ino!==current.ino)throw denied();};
  try {
    if(!/^[a-f0-9]{64}$/.test(expectedSha256)||!original.isFile()||
      ![0,process.getuid?.()].includes(original.uid)||original.nlink!==1||original.mode&0o022)throw denied();
    const archiveHash=createHash('sha256');
    await pipeline(fs.createReadStream(file,{fd,autoClose:false,start:0,end:original.size-1}),
      new Writable({write(chunk:Buffer,_encoding,done){archiveHash.update(chunk);done();}}));
    unchanged();if(archiveHash.digest('hex')!==expectedSha256)throw denied();
    const members=inventory(fd,original.size);
    const executables=members.filter(member=>!member.directory&&!member.link&&
      /^Aglit AI\.app\/Contents\/MacOS\/[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,127}$/.test(member.name));
    if(executables.length!==1||!(executables[0].mode&0o111))throw denied();
    const executable=path.posix.basename(executables[0].name);
    if(executable.includes('..'))throw denied();
    const hash=async(member:Member|undefined)=>{
      if(!member||member.directory||member.link||member.size<1||member.size>1024**3)throw denied();
      const digest=createHash('sha256');let size=0,crc=0xffffffff;
      const sink=new Writable({write(chunk:Buffer,_encoding,done){
        size+=chunk.length;if(size>member.size){done(denied());return;}
        digest.update(chunk);for(const byte of chunk)crc=crcTable[(crc^byte)&255]^(crc>>>8);done();
      }});
      const input=fs.createReadStream(file,{fd,autoClose:false,start:member.data,end:member.data+member.compressed-1});
      if(member.method===8)await pipeline(input,createInflateRaw(),sink);else await pipeline(input,sink);
      if(size!==member.size||((crc^0xffffffff)>>>0)!==member.crc)throw denied();
      unchanged();return digest.digest('hex');
    };
    const resourcesSha256=await hash(members.find(member=>member.name==='Aglit AI.app/Contents/_CodeSignature/CodeResources'));
    const asarSha256=await hash(members.find(member=>member.name==='Aglit AI.app/Contents/Resources/app.asar'));
    const executableSha256=await hash(executables[0]);
    unchanged();
    return Object.freeze({executable,resourcesSha256,asarSha256,executableSha256,
      archiveBytes:original.size,expandedBytes:members.reduce((sum,member)=>sum+member.size,0)});
  } catch {throw denied();} finally {fs.closeSync(fd);}
}
