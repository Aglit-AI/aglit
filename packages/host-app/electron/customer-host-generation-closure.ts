import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createInflateRaw} from 'node:zlib';
import {Readable,Writable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import type {ReleaseReceipt} from '../../../scripts/deploy/github-package-contract.cjs';
import {hostGenerationDenied} from './customer-host-generation-contract';
import {inventory,crcTable} from './customer-host-generation-zip';

const stamp=(s:fs.Stats)=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.uid,s.gid,s.mode,s.nlink].join(':');
const canonical=(value:string)=>process.platform==='win32'?value.toLowerCase():value;
/** Authenticode seals the EXE, not app.asar. Every Windows launch additionally
 * re-hashes the retained public ZIP and compares the actual entire generation
 * against its independently decoded closure. Mutable local metadata cannot
 * substitute for these original published bytes. Reads allocate no archive copy. */
export async function verifyHostGenerationClosure(directory:string,application:string,receipt:ReleaseReceipt):Promise<void>{
  const archive=path.join(directory,'archive.zip'),asset=receipt.assets.find(row=>row.name.endsWith('.zip'));
  if(!asset)throw hostGenerationDenied();const original=fs.lstatSync(archive),fd=fs.openSync(archive,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)),deadline=Date.now()+15*60*1000;
  try{
    if(!original.isFile()||original.isSymbolicLink()||original.nlink!==1||original.size!==asset.size||stamp(fs.fstatSync(fd))!==stamp(original)||canonical(fs.realpathSync(archive))!==canonical(archive))throw hostGenerationDenied();
    const sha256=createHash('sha256'),sha512=createHash('sha512');for await(const chunk of fs.createReadStream(archive,{fd,autoClose:false,start:0})){if(Date.now()>deadline)throw hostGenerationDenied();sha256.update(chunk);sha512.update(chunk);}
    if(sha256.digest('hex')!==asset.sha256||sha512.digest('base64')!==asset.sha512)throw hostGenerationDenied();
    const members=inventory(fd,original.size),allowed=new Map<string,'directory'|'file'|'link'>();
    for(const member of members){allowed.set(member.name.toLowerCase(),member.directory?'directory':member.link?'link':'file');let parent=path.posix.dirname(member.name);while(parent!=='.'){allowed.set(parent.toLowerCase(),'directory');parent=path.posix.dirname(parent);}}
    let actualCount=0;const walk=(root:string,relative='')=>{for(const name of fs.readdirSync(root)){
      const item=path.join(root,name),key=(relative?relative+'/':'')+name,expected=allowed.get(key.toLowerCase()),s=fs.lstatSync(item);
      if(++actualCount>allowed.size||!expected||s.isSymbolicLink()&&expected!=='link'||s.isDirectory()&&expected!=='directory'||s.isFile()&&expected!=='file'||!s.isFile()&&!s.isDirectory()&&!s.isSymbolicLink())throw hostGenerationDenied();
      if(s.isDirectory())walk(item,key);
    }};walk(process.platform==='darwin'?directory:application);
    // Mac callers use deep native resource sealing instead of this Windows walk.
    if(actualCount!==allowed.size)throw hostGenerationDenied();
    for(const member of members){
      if(Date.now()>deadline)throw hostGenerationDenied();const actual=path.join(application,...member.name.split('/'));
      if(member.directory)continue;
      if(member.link)throw hostGenerationDenied();
      let size=0,crc=0xffffffff;const expectedHash=createHash('sha256');
      const sink=new Writable({write(chunk:Buffer,_encoding,callback){try{size+=chunk.length;if(size>member.size||Date.now()>deadline)throw hostGenerationDenied();expectedHash.update(chunk);for(const b of chunk)crc=crcTable[(crc^b)&255]^(crc>>>8);callback();}catch(error){callback(error as Error);}}});
      const input=member.compressed?fs.createReadStream(archive,{fd,autoClose:false,start:member.data,end:member.data+member.compressed-1}):Readable.from([]);
      if(member.method===8)await pipeline(input,createInflateRaw(),sink);else await pipeline(input,sink);
      if(size!==member.size||((crc^0xffffffff)>>>0)!==member.crc)throw hostGenerationDenied();
      const before=fs.lstatSync(actual),held=fs.openSync(actual,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
      try{
        if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size!==member.size||canonical(fs.realpathSync(actual))!==canonical(actual)||stamp(fs.fstatSync(held))!==stamp(before))throw hostGenerationDenied();
        const actualHash=createHash('sha256');for await(const chunk of fs.createReadStream(actual,{fd:held,autoClose:false,start:0})){if(Date.now()>deadline)throw hostGenerationDenied();actualHash.update(chunk);}
        if(actualHash.digest('hex')!==expectedHash.digest('hex')||stamp(fs.fstatSync(held))!==stamp(before)||stamp(fs.lstatSync(actual))!==stamp(before))throw hostGenerationDenied();
      }finally{fs.closeSync(held);}
    }
    if(stamp(fs.fstatSync(fd))!==stamp(original)||stamp(fs.lstatSync(archive))!==stamp(original))throw hostGenerationDenied();
  }finally{fs.closeSync(fd);}
}
