'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const sha=bytes=>crypto.createHash('sha512').update(bytes).digest('hex');
function hashFd(fd){const hash=crypto.createHash('sha512'),buffer=Buffer.alloc(1024*1024);let position=0,n;while((n=fs.readSync(fd,buffer,0,buffer.length,position))){hash.update(buffer.subarray(0,n));position+=n;if(position>2*1024**3)throw Error('Bounded signed input required');}return hash.digest('hex');}
const fixed=(arch)=>[
 ['runtime-node','dist-electron/runtime/node'],
 ['claude',`node_modules/@anthropic-ai/claude-code-darwin-${arch}/claude`],
 ['codex',`node_modules/@openai/codex-darwin-${arch}/vendor/${arch==='arm64'?'aarch64':'x86_64'}-apple-darwin/bin/codex`],
 ['codex-host',`node_modules/@openai/codex-darwin-${arch}/vendor/${arch==='arm64'?'aarch64':'x86_64'}-apple-darwin/bin/codex-code-mode-host`],
 ['ffmpeg',`node_modules/@ffmpeg-installer/darwin-${arch}/ffmpeg`],
];
function perFileContract(options,file){
 const value=options.optionsForFile?options.optionsForFile(file):null;
 if(!value||Object.getPrototypeOf(value)!==Object.prototype||Object.keys(value).some(k=>!['entitlements','hardenedRuntime','timestamp','requirements','additionalArguments','signatureFlags'].includes(k))||value.hardenedRuntime!==true||value.timestamp!==undefined||value.requirements!==undefined||value.signatureFlags!==undefined||!Array.isArray(value.additionalArguments)||value.additionalArguments.length||typeof value.entitlements!=='string')return null;
 const entitlements=path.resolve(value.entitlements),s=fs.lstatSync(entitlements);
 if(!s.isFile()||s.isSymbolicLink()||s.size>65536||fs.realpathSync(entitlements)!==entitlements)return null;
 return {version:1,identity:options.identity,team:'8DVJD3J343',entitlements,entitlementsSha512:sha(fs.readFileSync(entitlements)),hardenedRuntime:true,timestamp:'default',requirements:null,additionalArguments:[],keychain:options.keychain||null};
}
function same(a,b){return JSON.stringify(a)===JSON.stringify(b);}
function prepareSignedInputSlots(options,signerSource){
 if(process.platform!=='darwin'||options.platform!=='darwin'||options.type!=='distribution'||options.provisioningProfile||!process.env.AGLIT_PACKAGE_BUILD_RESERVATION)return {options,verify:()=>{},skipped:'legacy-or-other-signing'};
 if(typeof options.identity!=='string'||!/^[a-f0-9]{40}$/i.test(options.identity)||typeof options.optionsForFile!=='function')return {options,verify:()=>{},skipped:'unsupported-signing-contract'};
 const root=path.resolve(__dirname,'../../../..'),lifecycle=require('../../../../scripts/deploy/package-output-lifecycle.cjs'),allocation=require('../../../../scripts/deploy/package-output-allocation.cjs');
 const reference=lifecycle.parseReference(process.env.AGLIT_PACKAGE_BUILD_RESERVATION),context=lifecycle.context(reference,{sourceRoot:root});
 if(!context)return {options,verify:()=>{},skipped:'legacy-build'};
 const original=allocation.original(context.capsule,context.record.allocationSha256),app=path.resolve(options.app),folder=path.basename(path.dirname(app));
 if(context.record.packageName!=='desktop-app'||path.dirname(path.dirname(app))!==original.outputs.outputDirectory||!['mac','mac-arm64','mac-x64'].includes(folder))throw Error('Original Desktop signing stage required');
 const arch=folder==='mac-arm64'?'arm64':'x64',requests=[];
 for(const layout of ['app','app.asar.unpacked'])for(const [role,relative]of fixed(arch)){
  const file=path.join(app,'Contents/Resources',layout,relative);
  if(!fs.existsSync(file))continue;
  const contract=perFileContract(options,file);
  if(!contract)continue;
  requests.push({role,layout,relative,contract});
 }
 if(!requests.length)return {options,verify:()=>{},skipped:'no-supported-fixed-inputs'};
 const signerBytes=fs.readFileSync(signerSource);
 if(crypto.createHash('sha256').update(signerBytes).digest('hex')!=='46772fa7206ce169f2983ad0fc2ab4666a0db2098dc3a6466135f0b41377cb39')return {options,verify:()=>{},skipped:'unreviewed-signer-source'};
 const signerSha512=sha(signerBytes);
 const guard=()=>{if(fs.existsSync(path.join(context.capsule,'native-output-custody.json')))throw Error('Sealed App signing reuse forbidden');lifecycle.assertAllocation(reference);};
 guard();
 const result=JSON.parse(execFileSync('/usr/bin/python3',[path.join(__dirname,'native-signed-input-slots.py'),path.join(root,'packages/desktop-app'),app],{input:JSON.stringify({version:1,arch,signerSha512,requests})+'\n',encoding:'utf8',timeout:600000,maxBuffer:65536,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},stdio:['pipe','pipe','pipe']}));
 guard();
 if(result.kind!=='aglit-native-signed-input-slots-v1'||!Array.isArray(result.prepared)||result.prepared.length>10)throw Error('Invalid signed-slot result');
 const admitted=new Map();
 try{for(const row of result.prepared){
  const request=requests.find(r=>r.role===row.role&&r.layout===row.layout),file=request&&path.join(app,'Contents/Resources',request.layout,request.relative);
  if(Object.keys(row).sort().join(',')!=='cacheHit,layout,path,privateAfterBytes,role,sha512'||typeof row.cacheHit!=='boolean'||!file||row.path!==file||row.privateAfterBytes!==0||!/^[a-f0-9]{128}$/.test(row.sha512||'')||admitted.has(file)||!same(perFileContract(options,file),request.contract))throw Error('Signed-slot contract changed');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let owned=true;
  try{const s=fs.fstatSync(fd);
   if(!s.isFile()||s.nlink!==1||hashFd(fd)!==row.sha512)throw Error('Prepared signed input changed');
   admitted.set(file,{fd,stat:s,sha512:row.sha512,contract:request.contract});owned=false;
  }finally{if(owned)fs.closeSync(fd);}
 }
 }catch(error){for(const row of admitted.values())fs.closeSync(row.fd);throw error;}
 const originalIgnore=options.ignore===undefined?[]:Array.isArray(options.ignore)?options.ignore:[options.ignore];
 let closed=false;
 return {options:{...options,ignore:file=>admitted.has(file)||originalIgnore.some(pattern=>typeof pattern==='function'?pattern(file):Boolean(file.match(pattern)))},result,
  verify(){try{guard();for(const [file,row]of admitted){const s=fs.fstatSync(row.fd),named=fs.lstatSync(file);if(['dev','ino','mode','uid','gid','nlink','size','mtimeMs','ctimeMs'].some(k=>row.stat[k]!==s[k]||s[k]!==named[k])||hashFd(row.fd)!==row.sha512||!same(perFileContract(options,file),row.contract))throw Error('Signed input changed during App signing');}}finally{if(!closed){closed=true;for(const row of admitted.values())fs.closeSync(row.fd);}}},
  close(){if(!closed){closed=true;for(const row of admitted.values())fs.closeSync(row.fd);}},
 };
}
module.exports={prepareSignedInputSlots,perFileContract};
