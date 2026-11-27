'use strict';
// Read-only preparation for the registered Store workflows. This never builds,
// selects a package, writes acceptance receipts, or performs a Store mutation.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'../../..'),host=path.join(root,'packages/host-app');
const custody=require('../../../scripts/deploy/customer-controller-windows-custody.cjs');
const receipts=require('../../../scripts/deploy/package-build-receipt.cjs');
const {parseIdentity,options}=require(path.join(host,'scripts/windows-store-options.cjs'));
const {parseSelection}=require(path.join(host,'scripts/windows-store-selection.cjs'));
const need=(value,message)=>{if(!value)throw Error(message);};
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function prepare(){
 need(process.argv.length===2,'Store preparation accepts no artifact or identity overrides');
 need(process.platform==='win32'&&process.arch==='x64','Original native Windows Store runner required');
 const source=receipts.sourceHead(root);
 need(!process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT||process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===source,'Frozen Pipeline source changed');
 const selected=path.join(root,'.deploy-state/host-app-package.json');
 const selectedBytes=custody.heldPrivateWindowsBytes(selected,65536),built=JSON.parse(selectedBytes);
 receipts.validateBuild(built,'host-app','win');
 need(built.source===source&&built.windowsSigningPolicy==='unsigned-build-only','Current original unsigned Host build required');
 const identity=parseIdentity(JSON.parse(fs.readFileSync(path.join(root,'packages/host-app/windows-store-identity.json'),'utf8')));
 const expected={...options(identity,'store'),version:built.version};
 const release=path.join(root,'release'),uuid='[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
 const storeSelected=path.join(root,'.deploy-state/host-app-store-package.json');
 const storeSelectedBytes=custody.heldPrivateWindowsBytes(storeSelected,65536);
 const selection=parseSelection(JSON.parse(storeSelectedBytes));
 need(selection.sourceCommit===source&&selection.version===built.version&&selection.productId===identity.productId&&selection.originalHostReceiptSha256===hash(selectedBytes),'Current producer-selected Store package required');
 const file=path.join(root,...selection.recordRelativePath.split('/'));
  const bytes=custody.heldPrivateWindowsBytes(file,65536),record=JSON.parse(bytes);
  need(hash(bytes)===selection.recordSha256&&record.sourceCommit===source&&record.originalHostReceiptSha256===hash(selectedBytes)&&record.mode==='store','Selected original Store receipt required');
  need(record.kind==='aglit-windows-store-upload-build-v1'&&record.productId===identity.productId&&record.version===built.version,'Original Store package binding required');
  need(record.identity&&['identityName','publisher','publisherDisplayName','displayName','applicationId','version'].every(key=>record.identity[key]===expected[key]),'Production Store identity changed');
  need(record.inspection?.kind==='aglit-native-windows-store-byte-inspection-v1'&&record.inspection.storeSigned===false&&record.inspection.installed===false,'Original native Store byte inspection required');
  need(record.upload&&typeof record.file==='string'&&typeof record.upload.file==='string','Original AppXUpload container required');
  const directory=path.dirname(record.file);
  need(path.dirname(directory)===release&&new RegExp('^customer-(?:'+uuid+'|[a-f0-9]{12})$').test(path.basename(directory))&&path.dirname(record.upload.file)===directory,'Original Store output directory required');
  need(path.basename(record.file)===expected.artifactName.replace('${version}',built.version)&&record.upload.file===record.file.replace(/\.appx$/,'.appxupload'),'Exact Store upload filename required');
  const proofs=custody.admitWindowsArtifactFiles([record.file,record.upload.file]);
  need(proofs[0].bytes===record.bytes&&proofs[0].sha256===record.sha256&&proofs[1].bytes===record.upload.bytes&&proofs[1].sha256===record.upload.sha256,'Retained Store package bytes changed');
  need(custody.heldPrivateWindowsBytes(file,65536).equals(bytes),'Original Store receipt changed during inspection');
 need(receipts.sourceHead(root)===source&&custody.heldPrivateWindowsBytes(selected,65536).equals(selectedBytes)&&custody.heldPrivateWindowsBytes(storeSelected,65536).equals(storeSelectedBytes),'Original source or package selection changed');
 return {kind:'aglit-windows-store-submission-preparation-v1',source,version:built.version,productId:identity.productId,originalHostReceiptSha256:hash(selectedBytes),record:file,recordSha256:hash(bytes),appx:record.file,upload:record.upload.file,uploadBytes:proofs[1].bytes,uploadSha256:proofs[1].sha256,prepared:true,behavioralAcceptanceVerified:false,uploaded:false,submittedForReview:false,published:false};
}
if(require.main===module){try{const result=prepare();require('../../pipeline-app/src/pipeline-agent-candidate.cjs').writeCandidate({kind:'aglit-release-candidate-v1',sourceCommit:result.source,packagePath:'packages/host-app',platform:'win',version:result.version,build:result.version,artifactSha256:result.uploadSha256,channel:'windows-store'},process.env,result);console.log(JSON.stringify(result));}catch(error){console.error(error.message);process.exitCode=1;}}
module.exports={prepare};
