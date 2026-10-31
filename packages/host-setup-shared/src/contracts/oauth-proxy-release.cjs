'use strict';
const {createHash}=require('node:crypto');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const oauthProxyLibraryRelease=Object.freeze({
  version:'8.0.39',sourceCommit:'ceb045a129d43f805e93a5e4aef3a59b108f34f7',
  licenseSha256:'879792e89cf1bdd6a8d446033ec87e30496f97dcafc4656dc53f641509b346a6',
  windowsLicenseSha256:'93df585e5fa07ead6d47a3ab2dbdf0255782a39fe830022c0274a70394223cc8',
  executableSha256:Object.freeze({'darwin-arm64':'510a1f974a5b409bd9ee016d6f9ebcf6eb0b0f2a562858543d15af0e8deb5275','win32-x64':'42574a2a028058ab0e7473e15b99cbb5e5370a46c70839c830758ee549b7a052'}),
  archive:Object.freeze({'darwin-arm64':Object.freeze({name:'CLIProxyAPI_8.0.39_darwin_aarch64.tar.gz',sha256:'1febf0f15bef7cc70630496a4f5b145d1faafedf2c8bf0ae4d5648f0972b24be'}),'win32-x64':Object.freeze({name:'CLIProxyAPI_8.0.39_windows_amd64.zip',sha256:'41ab6cdde60e9c190ded5f7fce27e5b3090a83b75895d7fbb879675f563936e0'})}),
  macCodePrefixSha256:'0a719448c5a367ccd1be358e59a922c38906a09d407aea035214fb40ad2beb94',
  macPublisherRequirement:'=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343" and certificate leaf[subject.CN] = "Developer ID Application: Aglit AI, Inc. (8DVJD3J343)"',
});
/** Normalize only the existing trailing code-signature size and LINKEDIT sizes.
 * Program bytes, load-command layout and signature offset remain pinned. */
function macCodePrefix(bytes){
  const bad=()=>{throw Error('Pinned OAuth helper code required');};
  if(!Buffer.isBuffer(bytes)||bytes.length<32||bytes.length>268435456||bytes.readUInt32LE(0)!==0xfeedfacf||
      bytes.readUInt32LE(4)!==16777228||bytes.readUInt32LE(8)!==0||bytes.readUInt32LE(12)!==2)bad();
  const count=bytes.readUInt32LE(16),length=bytes.readUInt32LE(20),normalized=Buffer.from(bytes);
  let cursor=32,signature,linkedit=false;
  if(!count||count>128||length>1048576||32+length>bytes.length)bad();
  for(let i=0;i<count;i++){
    if(cursor+8>32+length)bad();
    const cmd=bytes.readUInt32LE(cursor),size=bytes.readUInt32LE(cursor+4);
    if(size<8||size%8||cursor+size>32+length)bad();
    if(cmd===0x1d){if(signature!==undefined||size!==16)bad();signature=bytes.readUInt32LE(cursor+8);
      const n=bytes.readUInt32LE(cursor+12);if(signature<32+length||signature+n!==bytes.length||n<12)bad();
      normalized.writeUInt32LE(0,cursor+12);}
    if(cmd===0x19&&bytes.subarray(cursor+8,cursor+24).equals(Buffer.from('__LINKEDIT\0\0\0\0\0\0'))){
      if(linkedit||size!==72)bad();linkedit=true;
      normalized.writeBigUInt64LE(0n,cursor+32);normalized.writeBigUInt64LE(0n,cursor+48);}
    cursor+=size;
  }
  if(cursor!==32+length||signature===undefined||!linkedit)bad();
  return hash(normalized.subarray(0,signature));
}
function checkOAuthProxyExecutable(bytes,platformArch){
  const expected=oauthProxyLibraryRelease.executableSha256[platformArch];
  if(!expected||!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>268435456)throw Error('Pinned OAuth helper required');
  if(hash(bytes)===expected)return 'vendor';
  if(platformArch==='darwin-arm64'&&macCodePrefix(bytes)===oauthProxyLibraryRelease.macCodePrefixSha256)return 'publisher-required';
  throw Error('Pinned OAuth helper required');
}
module.exports={oauthProxyLibraryRelease,checkOAuthProxyExecutable};
