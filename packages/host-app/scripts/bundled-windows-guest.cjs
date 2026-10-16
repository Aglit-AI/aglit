'use strict';
// Build-only immutable ZIP admission. Never part of the host controller closure.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),zlib=require('node:zlib');
const buildInfo='resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json';
const fail=()=>{throw Error('Pinned bundled Windows guest archive admission failed');};
const need=value=>{if(!value)fail();};
const stamp=st=>[st.dev,st.ino,st.nlink,st.size,st.mode,st.mtimeMs,st.ctimeMs].join(':');
function admitBundledWindowsGuestArchive(file,baseline,admitDirectory){
 need(process.platform==='win32'&&process.arch==='x64'&&typeof file==='string'&&path.isAbsolute(file)&&path.resolve(file).toLowerCase()===file.toLowerCase());
 need(baseline&&Number.isSafeInteger(baseline.bytes)&&baseline.bytes>=65536&&baseline.bytes<=8589934592&&/^[a-f0-9]{64}$/.test(baseline.sha256)&&/^[a-f0-9]{40}$/.test(baseline.sourceCommit));
 need(typeof admitDirectory==='function');admitDirectory(path.dirname(file),true);
 const original=fs.lstatSync(file);need(original.isFile()&&!original.isSymbolicLink()&&original.nlink===1&&original.size===baseline.bytes&&fs.realpathSync(file).toLowerCase()===file.toLowerCase());
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 const take=(offset,length)=>{need(Number.isSafeInteger(offset)&&Number.isSafeInteger(length)&&offset>=0&&length>=0&&offset+length<=original.size);const bytes=Buffer.alloc(length);need(fs.readSync(fd,bytes,0,length,offset)===length);return bytes;};
 try{
  need(stamp(fs.fstatSync(fd))===stamp(original));
  const hash=crypto.createHash('sha256'),buffer=Buffer.alloc(1024*1024);
  for(let position=0;position<original.size;){const count=fs.readSync(fd,buffer,0,Math.min(buffer.length,original.size-position),position);need(count>0);hash.update(buffer.subarray(0,count));position+=count;}
  need(hash.digest('hex')===baseline.sha256);
  const tailOffset=Math.max(0,original.size-65557),tail=take(tailOffset,original.size-tailOffset);let eocd=-1;
  for(let i=tail.length-22;i>=0;i--)if(tail.readUInt32LE(i)===0x06054b50&&i+22+tail.readUInt16LE(i+20)===tail.length){eocd=i;break;}
  need(eocd>=0);const end=tail.subarray(eocd);
  // ZIP64 and split archives are deliberately refused rather than partially admitted.
  const count=end.readUInt16LE(10),length=end.readUInt32LE(12),offset=end.readUInt32LE(16);
  need(end.readUInt16LE(4)===0&&end.readUInt16LE(6)===0&&end.readUInt16LE(8)===count&&count>0&&count<40000&&count!==65535&&length<=16*1024**2&&offset!==0xffffffff&&offset+length===tailOffset+eocd);
  const central=take(offset,length),expected=new Map(baseline.files.map(row=>[row.path.toLowerCase(),row]));
  need(expected.size===baseline.files.length);const seen=new Set(),directories=new Set(),seenDirectories=new Set();
  for(const row of baseline.files){const parts=row.path.split('/');parts.pop();while(parts.length){directories.add(parts.join('/'));parts.pop();}}let cursor=0,info;
  for(let i=0;i<count;i++){
   need(cursor+46<=central.length&&central.readUInt32LE(cursor)===0x02014b50);
   const flags=central.readUInt16LE(cursor+8),method=central.readUInt16LE(cursor+10),compressed=central.readUInt32LE(cursor+20),bytes=central.readUInt32LE(cursor+24),nameLength=central.readUInt16LE(cursor+28),extra=central.readUInt16LE(cursor+30),comment=central.readUInt16LE(cursor+32),local=central.readUInt32LE(cursor+42),attributes=central.readUInt32LE(cursor+38);
   need(!(flags&1)&&[0,8].includes(method)&&compressed!==0xffffffff&&bytes!==0xffffffff&&local!==0xffffffff&&central.readUInt16LE(cursor+34)===0&&cursor+46+nameLength+extra+comment<=central.length&&((attributes>>>16)&0xf000)!==0xa000&&!(attributes&0x400));
   const name=central.subarray(cursor+46,cursor+46+nameLength).toString('utf8');
   need(!/[\\:\x00-\x1f\x7f]/.test(name)&&!name.startsWith('/')&&name.split('/').every((part,index,parts)=>part!=='.'&&part!=='..'&&(part!==''||index===parts.length-1)));
   if(name.endsWith('/')){const directory=name.slice(0,-1);need(bytes===0&&directories.has(directory)&&!seenDirectories.has(directory));seenDirectories.add(directory);cursor+=46+nameLength+extra+comment;continue;}
   const row=expected.get(name.toLowerCase());need(row&&row.path===name&&row.bytes===bytes&&!seen.has(name.toLowerCase()));seen.add(name.toLowerCase());
   if(name===buildInfo){
    need(bytes<=1048576&&compressed<=2*1048576);const header=take(local,30);need(header.readUInt32LE(0)===0x04034b50&&header.readUInt16LE(6)===flags&&header.readUInt16LE(8)===method);
    const localName=take(local+30,header.readUInt16LE(26)).toString('utf8');need(localName===name);
    const payload=take(local+30+header.readUInt16LE(26)+header.readUInt16LE(28),compressed),decoded=method===0?payload:zlib.inflateRawSync(payload,{maxOutputLength:1048576});
    need(decoded.length===bytes&&crypto.createHash('sha256').update(decoded).digest('hex')===row.sha256);info=JSON.parse(decoded.toString('utf8'));
   }
   cursor+=46+nameLength+extra+comment;
  }
  need(cursor===central.length&&seen.size===expected.size&&info&&info.gitCommit===baseline.sourceCommit&&info.version===baseline.version&&info.fingerprint===baseline.baselineFingerprint&&info.dirty===false);
  need(stamp(fs.fstatSync(fd))===stamp(original)&&stamp(fs.lstatSync(file))===stamp(original));admitDirectory(path.dirname(file),true);
 }finally{fs.closeSync(fd);}
 return Object.freeze({file,resource:'customer-windows-guest-baseline.zip',verify:()=>admitBundledWindowsGuestArchive(file,baseline,admitDirectory)});
}
module.exports={admitBundledWindowsGuestArchive};
