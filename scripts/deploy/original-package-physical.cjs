'use strict';
// Public provenance only. The original build, publication, selector and private
// evidence stay on the producer; physical maintenance is a separate authority.
const release=require('./github-package-contract.cjs');
const schema=require('./original-package-physical.schema.json');
const {canonical,hash}=require('../../packages/host-setup-shared/src/contracts/customer-download-native-acceptance.cjs');
const need=x=>{if(!x)throw Error('Exact original PackageCD physical projection required');};
const closed=(x,keys)=>need(x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===keys.slice().sort().join(','));
function parse(candidate,evidence){
 need(release.fields(candidate,schema));closed(evidence,['receipt','inspection']);
 const receipt=release.parseReceipt(evidence.receipt),inspection=evidence.inspection;
 closed(inspection,['kind','mechanism','inspectorSourceSha256','guardianSourceSha256','receiptSha256','completedAt']);
 need(inspection.kind==='aglit-original-package-native-inspection-v1'&&inspection.mechanism==='canonical-publisher-inspect-v1'&&
   [inspection.inspectorSourceSha256,inspection.guardianSourceSha256,inspection.receiptSha256].every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x))&&Number.isSafeInteger(inspection.completedAt)&&inspection.completedAt>0&&inspection.completedAt<=Date.now());
 const assets=receipt.assets.map(({name,size,sha256})=>({name,size,sha256}));
 need(receipt.package==='host-app'&&receipt.platform==='mac'&&receipt.sourceCommit===candidate.sourceCommit&&receipt.version===candidate.versionString&&
   canonical(assets)===canonical(candidate.assets)&&new Set(assets.map(x=>x.name)).size===3&&assets[0].name.endsWith('.dmg')&&assets[1].name.endsWith('.zip')&&assets[2].name.endsWith('.zip.blockmap')&&
   assets[0].sha256===candidate.installerSha256&&assets[0].size===candidate.installerBytes&&hash(JSON.stringify(receipt)+'\n')===candidate.inspectionReceiptSha256&&inspection.receiptSha256===candidate.inspectionReceiptSha256);
 return{candidate,receipt,inspection};
}
function project(ctx){
 need(ctx.family==='original-package-cd'&&ctx.platform==='mac');const op=ctx.operation;
 const candidate={version:1,kind:'aglit-original-package-physical-candidate-v1',jobId:ctx.job.id,sourceCommit:ctx.job.sha,sourceTree:ctx.sourceTree,platform:'mac',versionString:ctx.candidate.versionString,inputSha256:ctx.inputSha256,assets:ctx.candidate.assets,installerSha256:ctx.candidate.installerSha256,installerBytes:ctx.candidate.installerBytes,inspectionReceiptSha256:op.inspection.receiptSha256,channel:ctx.channel,buildOperationId:op.buildOperationId,publicationOperationId:op.publicationOperationId,employee:Object.fromEntries(['deviceId','originalHostDns','hostBinding','owner'].map(k=>[k,op.employee[k]]))};
 const evidence={receipt:ctx.receipt,inspection:op.inspection};parse(candidate,evidence);return{candidate,evidence};
}
function context(args){
 closed(args,['family','stage','job','inputSha256']);need(args.family==='original-package-physical');
 closed(args.job,['id','sha','resourceId']);const fs=require('node:fs'),path=require('node:path'),source=require('./pipeline-customer-download-physical-source.cjs');
 need(args.job.resourceId==='customer-download-mac'&&args.stage===source.stageRoot(args.job.id,args.job.sha));
 const stage=args.stage,root=path.join(stage,'source');
 const {candidate,receipt,inspection}=parse(JSON.parse(privateBytes(path.join(stage,'original-candidate.json'))),JSON.parse(privateBytes(path.join(stage,'original-byte-inspection.json'))));
 need(candidate.jobId===args.job.id&&candidate.sourceCommit===args.job.sha&&candidate.inputSha256===args.inputSha256&&inspection.inspectorSourceSha256===hashFile(path.join(root,'scripts/deploy/scan-github-release.py'))&&inspection.guardianSourceSha256===hashFile(path.join(root,'scripts/deploy/windows-release-inspector.cjs')));
 source.verifyPhysicalSource(root,args.job.sha,candidate.sourceTree);
 const releaseDirectory=path.join(root,'release/candidate');for(const asset of candidate.assets){const f=path.join(releaseDirectory,asset.name),st=fs.lstatSync(f);need(st.isFile()&&!st.isSymbolicLink()&&st.uid===501&&st.nlink===1&&!(st.mode&0o077)&&st.size===asset.size&&fs.realpathSync(f)===f&&hashFile(f)===asset.sha256);}
 const qualificationDirectory=path.join(stage,'qualification'),acceptanceRoot=path.join(qualificationDirectory,'customer-download-native-acceptance'),inputRoot=path.join(acceptanceRoot,args.inputSha256),recordRoot=path.join(inputRoot,candidate.installerSha256);
 const core={sourceCommit:candidate.sourceCommit,sourceTree:candidate.sourceTree,platform:'mac',versionString:candidate.versionString,inputSha256:args.inputSha256,installerSha256:candidate.installerSha256,installerBytes:candidate.installerBytes,inspectionReceiptSha256:candidate.inspectionReceiptSha256,assets:candidate.assets};
 return{family:'original-package-cd',physical:true,root,platform:'mac',channel:candidate.channel,job:args.job,inputSha256:args.inputSha256,sourceTree:candidate.sourceTree,candidate,receipt,inspection,qualificationDirectory,acceptanceRoot,inputRoot,recordRoot,core,coreSha256:hash(canonical(core)),installer:path.join(releaseDirectory,receipt.assets[0].name),releaseDirectory};
}
function privateBytes(file){const fs=require('node:fs'),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const s=fs.fstatSync(fd),stamp=x=>[x.dev,x.ino,x.uid,x.mode,x.nlink,x.size,x.mtimeMs,x.ctimeMs].join(':');need(s.isFile()&&s.uid===501&&s.nlink===1&&!(s.mode&0o077)&&s.size>0&&s.size<=1048576&&fs.realpathSync(file)===file);const b=fs.readFileSync(fd);need(stamp(s)===stamp(fs.fstatSync(fd))&&stamp(s)===stamp(fs.lstatSync(file)));return b;}finally{fs.closeSync(fd);}}
const {hashFile}=require('../../packages/host-setup-shared/src/native/customer-download-process.cjs');
function hostFiles(ctx){
 const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),asset=ctx.receipt.assets.find(x=>x.name.endsWith('.zip'));need(asset);
 const file=path.join(ctx.releaseDirectory,asset.name),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),stamp=x=>[x.dev,x.ino,x.uid,x.mode,x.nlink,x.size,x.mtimeMs,x.ctimeMs].join(':');
 try{
  const before=fs.fstatSync(fd);need(before.isFile()&&before.uid===501&&before.nlink===1&&!(before.mode&0o077)&&before.size===asset.size&&fs.realpathSync(file)===file&&hashFile(file)===asset.sha256);
  const program=String.raw`import os,sys,zipfile,json,hashlib,base64,re
f=os.fdopen(os.dup(3),'rb');z=zipfile.ZipFile(f);rows=z.infolist();assert 3<=len(rows)<=100000
seen=set()
for row in rows:
 name=row.filename;assert name and len(name)<=4096 and not re.search(r'(^/|\\|:|[\x00-\x1f]|(^|/)\.{1,2}(/|$)|//)',name) and name.rstrip('/').casefold() not in seen;seen.add(name.rstrip('/').casefold())
result={}
for name,key,maximum in [('Aglit AI.app/Contents/MacOS/Aglit AI','executableSha256',268435456),('Aglit AI.app/Contents/Resources/app.asar','asarSha256',1073741824),('Aglit AI.app/Contents/Resources/customer-host-entry.json','entrySha256',16384)]:
 row=z.getinfo(name);assert 0<row.file_size<=maximum and not row.is_dir() and (row.external_attr>>16)&0o170000!=0o120000
 digest=hashlib.sha256();size=0;entry=bytearray()
 with z.open(row) as stream:
  while True:
   b=stream.read(1048576)
   if not b:break
   size+=len(b);assert size<=row.file_size;digest.update(b)
   if key=='entrySha256':entry.extend(b)
 assert size==row.file_size;result[key]=digest.hexdigest()
 if key=='entrySha256':result['entry']=base64.b64encode(entry).decode()
print(json.dumps(result,separators=(',',':')))`;
  const result=JSON.parse(cp.execFileSync('/usr/bin/python3',['-I','-B','-c',program],{encoding:'utf8',timeout:120000,maxBuffer:32768,stdio:['ignore','pipe','ignore',fd]}));closed(result,['executableSha256','asarSha256','entrySha256','entry']);
  need(stamp(before)===stamp(fs.fstatSync(fd))&&stamp(before)===stamp(fs.lstatSync(file))&&hashFile(file)===asset.sha256);
  const bytes=Buffer.from(result.entry,'base64');need(bytes.length>0&&bytes.length<=16384&&bytes.toString('base64')===result.entry&&hash(bytes)===result.entrySha256);
  const entry=JSON.parse(bytes),entrySchema=require(entry.kind==='aglit-customer-controller-entry-v2'?'./customer-controller-entry-v2.schema.json':'./customer-controller-entry.schema.json');
  need(require('../../packages/host-setup-shared/src/contracts/customer-download-native-acceptance.cjs').matches(entrySchema,entry)&&entry.sourceCommit===ctx.job.sha&&entry.version===ctx.candidate.versionString);
  delete result.entry;return parseHostFiles(result);
 }finally{fs.closeSync(fd);}
}
function parseHostFiles(value){closed(value,['entrySha256','asarSha256','executableSha256']);need(Object.values(value).every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)));return value;}
module.exports={parse,project,context,hostFiles,parseHostFiles};
