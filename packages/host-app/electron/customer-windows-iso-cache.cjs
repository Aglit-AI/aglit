'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const schema=require('../../host-setup-shared/src/contracts/customer-windows-iso-selection.schema.json');
const name='selected-iso-v1.json';
const fail=()=>{throw Error('Original verified Windows installer selection required');};
const stamp=s=>[s.dev,s.ino,s.nlink,s.size,s.mtimeMs,s.ctimeMs,s.birthtimeMs].join(':');
function pin(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='bytes,sha256'||typeof value.sha256!=='string'||!/^[a-f0-9]{64}$/.test(value.sha256)||!Number.isSafeInteger(value.bytes)||value.bytes<schema.properties.bytes.minimum||value.bytes>schema.properties.bytes.maximum)fail();
}
function canonical(file){
 if(typeof file!=='string'||file.length>4096||!path.win32.isAbsolute(file)||!/^[A-Za-z]:\\/.test(file)||/[\x00-\x1f\x7f]/.test(file)||path.win32.normalize(file)!==file)fail();
}
async function regular(file,bytes){
 canonical(file);const s=await fs.promises.lstat(file);
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size<1||s.size>bytes||(await fs.promises.realpath(file)).toLowerCase()!==file.toLowerCase())fail();
 return s;
}
/** A metadata-free public-file check, never a guest/profile admission. Keep the
 * original descriptor through hashing and compare both held and named identity. */
async function verifyWindowsIso(file,expected,signal){
 pin(expected);signal.throwIfAborted();const named=await regular(file,expected.bytes);
 if(named.size!==expected.bytes)throw Error('Windows installation media changed');
 const fd=await fs.promises.open(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const held=await fd.stat();if(stamp(held)!==stamp(named))fail();
  const hash=createHash('sha256');let bytes=0;
  for await(const chunk of fd.createReadStream({autoClose:false,signal,highWaterMark:4*1024**2})){bytes+=chunk.length;if(bytes>expected.bytes)fail();hash.update(chunk);}
  if(bytes!==expected.bytes||hash.digest('hex')!==expected.sha256||stamp(await fd.stat())!==stamp(held)||stamp(await regular(file,expected.bytes))!==stamp(held))throw Error('Windows installation media changed');
  return Object.freeze({path:file,sha256:expected.sha256,bytes:expected.bytes});
 }finally{await fd.close();}
}
function parse(bytes,expected){
 pin(expected);if(!Buffer.isBuffer(bytes)||bytes.length>8192)fail();
 const value=JSON.parse(bytes.toString('utf8'));
 if(!value||Array.isArray(value)||Object.keys(value).sort().join(',')!==schema.required.slice().sort().join(',')||value.kind!==schema.properties.kind.const||value.version!==schema.properties.version.const||value.sha256!==expected.sha256||value.bytes!==expected.bytes)fail();
 canonical(value.path);if(!/\.iso$/i.test(value.path))fail();
 // First-party canonical encoding also rejects duplicate/escaped JSON keys.
 const canonicalBytes=Buffer.from(JSON.stringify(Object.fromEntries(schema.required.map(key=>[key,value[key]])))+'\n');
 if(!canonicalBytes.equals(bytes))fail();return value;
}
async function selection(directory,expected){
 canonical(directory);const file=path.join(directory,name);let named;
 try{named=await regular(file,8192);}catch(error){if(error.code==='ENOENT')return null;throw error;}
 const fd=await fs.promises.open(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const held=await fd.stat();if(stamp(held)!==stamp(named))fail();const bytes=await fd.readFile();if(stamp(await fd.stat())!==stamp(held)||stamp(await regular(file,8192))!==stamp(held))fail();return{file,stamp:stamp(held),value:parse(bytes,expected)};}finally{await fd.close();}
}
async function readRememberedWindowsIso(directory,expected,signal,assertSource){
 const remembered=await selection(directory,expected);if(!remembered)return null;
 try{await regular(remembered.value.path,expected.bytes);await assertSource?.(remembered.value.path);await verifyWindowsIso(remembered.value.path,expected,signal);}catch(error){if(error.code==='ENOENT')return null;throw error;}
 if(stamp(await regular(remembered.file,8192))!==remembered.stamp)fail();return remembered.value.path;
}
/** Compatibility with this same owner's existing unversioned public-media
 * pointer. The caller admits its exact private parent; no VM state is read. */
async function readOwnedWindowsIsoMedia(file,expected,signal,assertSource){
 pin(expected);let named;try{named=await regular(file,8192);}catch(error){if(error.code==='ENOENT')return null;throw error;}
 const fd=await fs.promises.open(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  if(stamp(await fd.stat())!==stamp(named))fail();const bytes=await fd.readFile(),value=JSON.parse(bytes.toString('utf8'));
  if(!value||Array.isArray(value)||Object.keys(value).sort().join(',')!==schema.$defs.ownedPublicMediaPointer.required.slice().sort().join(',')||value.sha256!==expected.sha256)fail();
  canonical(value.path);if(!/\.iso$/i.test(value.path))fail();const canonicalBytes=Buffer.from(JSON.stringify({path:value.path,sha256:value.sha256}));
  if(!bytes.equals(canonicalBytes)&&!bytes.equals(Buffer.concat([canonicalBytes,Buffer.from('\n')])))fail();
  try{await regular(value.path,expected.bytes);await assertSource?.(value.path);await verifyWindowsIso(value.path,expected,signal);}catch(error){if(error.code==='ENOENT')return null;throw error;}
  if(stamp(await fd.stat())!==stamp(named)||stamp(await regular(file,8192))!==stamp(named))fail();return value.path;
 }finally{await fd.close();}
}
/** Caller must establish this exact directory under the original native owner's
 * shared mini-computer root. Only a verified picker result is remembered. */
async function rememberWindowsIso(directory,file,expected,signal,assertLive){
 canonical(file);if(!/\.iso$/i.test(file))fail();
 await verifyWindowsIso(file,expected,signal);await assertLive();
 const previous=await selection(directory,expected);if(previous?.value.path===file)return file;
 const lockPath=path.join(directory,'selected-iso-v1.lock'),lock=await fs.promises.open(lockPath,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL,0o600);
 const temporary=path.join(directory,'selected-iso-'+randomUUID()+'.tmp');let created=false;
 try{
  const now=await selection(directory,expected);if(previous?.stamp!==now?.stamp)fail();
  const value={kind:schema.properties.kind.const,version:schema.properties.version.const,path:file,sha256:expected.sha256,bytes:expected.bytes};
  const output=await fs.promises.open(temporary,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL,0o600);created=true;
  try{await output.writeFile(JSON.stringify(value)+'\n');await output.sync();}finally{await output.close();}
  signal.throwIfAborted();await assertLive();
  const current=await selection(directory,expected);if(now?.stamp!==current?.stamp)fail();
  await fs.promises.rename(temporary,path.join(directory,name));created=false;return file;
 }finally{
  try{if(created)await fs.promises.unlink(temporary);}finally{
   const held=await lock.stat();await lock.close();const named=await fs.promises.lstat(lockPath);
   if(held.dev===named.dev&&held.ino===named.ino&&!named.isSymbolicLink())await fs.promises.unlink(lockPath);
  }
 }
}
module.exports={verifyWindowsIso,readRememberedWindowsIso,rememberWindowsIso,readOwnedWindowsIsoMedia};
