import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createInflateRaw} from 'node:zlib';
import {Readable,Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {type ReleaseReceipt} from '../../../scripts/deploy/github-package-contract.cjs';
import {hostGenerationDenied} from './customer-host-generation-contract';
import {generationApplication,generationDirectory,generationDirectoryFor,generationHash,generationRead,generationResources,generationRoot,generationStamp,admitGeneration} from './customer-host-generation-native';

import {inventory,crcTable} from './customer-host-generation-zip';

// Reviewed CD policy: decimal 10 GB, plus the complete expansion allowance.
const RESERVE=10_000_000_000;
function capacity(directory:string,additional=0){const s=fs.statfsSync(directory);if(!Number.isSafeInteger(s.bavail)||!Number.isSafeInteger(s.bsize)||s.bavail*s.bsize<RESERVE+additional)throw hostGenerationDenied();}

/** Extract only a held hash-admitted public ZIP into a new private fixed source
 * generation. Partial attempts are retained and never replayed/overwritten. */
export async function prepareHostGeneration(profile:string,receipt:ReleaseReceipt,archive:string):Promise<string>{
  await generationDirectory(generationRoot(profile));const directory=generationDirectoryFor(profile,receipt.sourceCommit);
  if(fs.existsSync(directory))throw hostGenerationDenied();
  const asset=receipt.assets.find(a=>a.name.endsWith('.zip'));if(!asset||path.basename(archive)!==asset.name)throw hostGenerationDenied();
  const before=fs.lstatSync(archive),fd=fs.openSync(archive,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{
    if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size!==asset.size||generationStamp(fs.fstatSync(fd))!==generationStamp(before))throw hostGenerationDenied();
    const sha256=createHash('sha256'),sha512=createHash('sha512');for await(const b of fs.createReadStream(archive,{fd,autoClose:false,start:0})){sha256.update(b);sha512.update(b);}
    if(sha256.digest('hex')!==asset.sha256||sha512.digest('base64')!==asset.sha512||generationStamp(fs.fstatSync(fd))!==generationStamp(before)||generationStamp(fs.lstatSync(archive))!==generationStamp(before))throw hostGenerationDenied();
    const members=inventory(fd,before.size);capacity(profile,members.reduce((n,m)=>n+m.size,0));
    // Exclusive directory creation is the local one-use preparation claim.
    await generationDirectory(directory,true);
    const output=process.platform==='darwin'?directory:generationApplication(profile,receipt.sourceCommit);if(output!==directory)await generationDirectory(output);
    const links:{file:string;target:string}[]=[],deadline=Date.now()+15*60*1000;
    for(const member of members){
      if(Date.now()>deadline)throw hostGenerationDenied();capacity(profile);const file=path.join(output,...member.name.split('/'));
      const relative=path.relative(output,file);if(relative.startsWith('..')||path.isAbsolute(relative))throw hostGenerationDenied();
      const parents:string[]=[];for(let parent=path.dirname(file);parent!==output;parent=path.dirname(parent))parents.unshift(parent);
      for(const parent of parents){try{fs.mkdirSync(parent,{mode:0o700});}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}const s=fs.lstatSync(parent);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(parent)!==parent)throw hostGenerationDenied();}
      if(member.directory){try{fs.mkdirSync(file,{mode:0o700});}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}const s=fs.lstatSync(file);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(file)!==file)throw hostGenerationDenied();continue;}
      let size=0,crc=0xffffffff;const chunks:Buffer[]=[];
      const observer=new Transform({transform(chunk:Buffer,_encoding,callback){try{size+=chunk.length;if(size>member.size||Date.now()>deadline)throw hostGenerationDenied();for(const b of chunk)crc=crcTable[(crc^b)&255]^(crc>>>8);capacity(profile);if(member.link)chunks.push(Buffer.from(chunk));callback(null,member.link?undefined:chunk);}catch(error){callback(error as Error);}}});
      const input=member.compressed?fs.createReadStream(archive,{fd,autoClose:false,start:member.data,end:member.data+member.compressed-1}):Readable.from([]);
      if(member.link){if(member.method===8)await pipeline(input,createInflateRaw(),observer);else await pipeline(input,observer);}
      else {const destination=fs.createWriteStream(file,{flags:'wx',mode:member.mode&0o111?0o700:0o600});if(member.method===8)await pipeline(input,createInflateRaw(),observer,destination);else await pipeline(input,observer,destination);}
      if(size!==member.size||((crc^0xffffffff)>>>0)!==member.crc)throw hostGenerationDenied();
      if(member.link){const target=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)),resolved=path.resolve(path.dirname(file),target),app=generationApplication(profile,receipt.sourceCommit);if(!target||path.isAbsolute(target)||/[\\\x00-\x1f\x7f]/.test(target)||!resolved.startsWith(app+path.sep))throw hostGenerationDenied();links.push({file,target});}
    }
    for(const link of links)fs.symlinkSync(link.target,link.file);
    for(const link of links){const real=fs.realpathSync(link.file);if(!real.startsWith(generationApplication(profile,receipt.sourceCommit)+path.sep))throw hostGenerationDenied();}
    if(generationStamp(fs.fstatSync(fd))!==generationStamp(before)||generationStamp(fs.lstatSync(archive))!==generationStamp(before))throw hostGenerationDenied();
    fs.renameSync(archive,path.join(directory,'archive.zip'));
    const resources=generationResources(profile,receipt.sourceCommit);
    fs.writeFileSync(path.join(directory,'resources.json'),JSON.stringify({kind:'aglit-host-generation-resources-v1',entrySha256:generationHash(generationRead(path.join(resources,'customer-host-entry.json'),16384)),appAsarSha256:generationHash(generationRead(path.join(resources,'app.asar'),128*1024**2))})+'\n',{flag:'wx',mode:0o600});
    fs.writeFileSync(path.join(directory,'receipt.json'),JSON.stringify(receipt)+'\n',{flag:'wx',mode:0o600});
    const resourcesSha256=generationHash(generationRead(path.join(directory,'resources.json')));
    await admitGeneration(profile,receipt.sourceCommit,generationHash(JSON.stringify(receipt)),resourcesSha256);return resourcesSha256;
  }finally{fs.closeSync(fd);}
}
