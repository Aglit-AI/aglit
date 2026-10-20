import fs from 'node:fs';
import path from 'node:path';
import {hostGenerationDenied} from './customer-host-generation-contract';

// Same public archive inventory/expanded bounds as scan-github-release.py.
const MAX_ENTRIES=150000,MAX_FILE=2*1024**3,MAX_TOTAL=16*1024**3;
export const crcTable=Array.from({length:256},(_v,n)=>{for(let i=0;i<8;i++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
export type Member={name:string;mode:number;method:number;flags:number;crc:number;size:number;compressed:number;offset:number;data:number;directory:boolean;link:boolean};
function bytes(fd:number,offset:number,size:number):Buffer{if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(size)||size<0)throw hostGenerationDenied();const b=Buffer.alloc(size);if(fs.readSync(fd,b,0,size,offset)!==size)throw hostGenerationDenied();return b;}
function integer64(b:Buffer,offset:number):number{const n=b.readBigUInt64LE(offset);if(n>BigInt(Number.MAX_SAFE_INTEGER))throw hostGenerationDenied();return Number(n);}
export function inventory(fd:number,length:number):Member[]{
  const tail=bytes(fd,Math.max(0,length-65557),Math.min(length,65557));let end=-1;
  for(let at=tail.length-22;at>=0;at--)if(tail.readUInt32LE(at)===0x06054b50&&at+22+tail.readUInt16LE(at+20)===tail.length){end=length-tail.length+at;break;}
  if(end<0)throw hostGenerationDenied();const e=bytes(fd,end,22);if(e.readUInt16LE(4)||e.readUInt16LE(6))throw hostGenerationDenied();
  let count=e.readUInt16LE(10),centralSize=e.readUInt32LE(12),centralOffset=e.readUInt32LE(16);
  if(e.readUInt16LE(8)!==count)throw hostGenerationDenied();
  if(count===65535||centralSize===0xffffffff||centralOffset===0xffffffff){
    const locator=bytes(fd,end-20,20);if(locator.readUInt32LE(0)!==0x07064b50||locator.readUInt32LE(4)!==0||locator.readUInt32LE(16)!==1)throw hostGenerationDenied();
    const record=bytes(fd,integer64(locator,8),56);if(record.readUInt32LE(0)!==0x06064b50||integer64(record,4)!==44||record.readUInt32LE(16)||record.readUInt32LE(20)||integer64(record,24)!==integer64(record,32))throw hostGenerationDenied();
    count=integer64(record,32);centralSize=integer64(record,40);centralOffset=integer64(record,48);
  }
  if(count<1||count>MAX_ENTRIES||centralSize>64*1024**2||centralOffset+centralSize>end)throw hostGenerationDenied();
  const central=bytes(fd,centralOffset,centralSize),members:Member[]=[],seen=new Set<string>();let at=0,total=0;
  for(let n=0;n<count;n++){
    if(at+46>central.length||central.readUInt32LE(at)!==0x02014b50)throw hostGenerationDenied();
    const flags=central.readUInt16LE(at+8),method=central.readUInt16LE(at+10),nameSize=central.readUInt16LE(at+28),extraSize=central.readUInt16LE(at+30),commentSize=central.readUInt16LE(at+32),mode=central.readUInt32LE(at+38)>>>16;
    if(at+46+nameSize+extraSize+commentSize>central.length||flags&~0x80e||![0,8].includes(method)||central.readUInt16LE(at+34))throw hostGenerationDenied();
    const nameBytes=central.subarray(at+46,at+46+nameSize),name=new TextDecoder('utf-8',{fatal:true}).decode(nameBytes);
    const directory=name.endsWith('/'),relative=directory?name.slice(0,-1):name;
    if(!relative||relative.length>2048||/[\\\x00-\x1f\x7f:]/.test(relative)||relative.startsWith('/')||relative.split('/').some(p=>!p||p==='.'||p==='..'||/[. ]$/.test(p)||process.platform==='win32'&&(/[<>"|?*]/.test(p)||/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(p)))||name!==name.normalize('NFC')||seen.has(relative.toLowerCase())||process.platform==='darwin'&&!relative.startsWith('Aglit AI.app/')&&relative!=='Aglit AI.app')throw hostGenerationDenied();
    seen.add(relative.toLowerCase());
    let size=central.readUInt32LE(at+24),compressed=central.readUInt32LE(at+20),offset=central.readUInt32LE(at+42);
    if(size===0xffffffff||compressed===0xffffffff||offset===0xffffffff){
      let extra=at+46+nameSize,zip64:Buffer|undefined;const stop=extra+extraSize;
      while(extra+4<=stop){const kind=central.readUInt16LE(extra),length=central.readUInt16LE(extra+2);if(extra+4+length>stop)throw hostGenerationDenied();if(kind===1){if(zip64)throw hostGenerationDenied();zip64=central.subarray(extra+4,extra+4+length);}extra+=4+length;}
      if(extra!==stop||!zip64)throw hostGenerationDenied();let p=0;
      if(size===0xffffffff){size=integer64(zip64,p);p+=8;}if(compressed===0xffffffff){compressed=integer64(zip64,p);p+=8;}if(offset===0xffffffff){offset=integer64(zip64,p);p+=8;}
    }
    const type=mode&0o170000,link=type===0o120000;
    if(![0,0o040000,0o100000,0o120000].includes(type)||directory&&(size!==0||link)||link&&(process.platform!=='darwin'||size>2048)||size>MAX_FILE||compressed>length||(total+=size)>MAX_TOTAL)throw hostGenerationDenied();
    const local=bytes(fd,offset,30),localNameSize=local.readUInt16LE(26),localExtraSize=local.readUInt16LE(28);
    if(local.readUInt32LE(0)!==0x04034b50||local.readUInt16LE(6)!==flags||local.readUInt16LE(8)!==method||localNameSize!==nameSize||!bytes(fd,offset+30,nameSize).equals(nameBytes))throw hostGenerationDenied();
    const data=offset+30+localNameSize+localExtraSize;if(data+compressed>centralOffset)throw hostGenerationDenied();
    members.push({name:relative,mode,method,flags,crc:central.readUInt32LE(at+16),size,compressed,offset,data,directory,link});at+=46+nameSize+extraSize+commentSize;
  }
  if(at!==central.length)throw hostGenerationDenied();
  const ordered=[...members].sort((a,b)=>a.offset-b.offset);for(let i=1;i<ordered.length;i++)if(ordered[i].offset<ordered[i-1].data+ordered[i-1].compressed)throw hostGenerationDenied();
  const names=new Map(members.map(member=>[member.name.toLowerCase(),member]));
  for(const member of members){let parent=path.posix.dirname(member.name);while(parent!=='.'){const entry=names.get(parent.toLowerCase());if(entry&&!entry.directory)throw hostGenerationDenied();parent=path.posix.dirname(parent);}}
  return members;
}
