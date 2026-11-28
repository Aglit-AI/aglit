'use strict';
const path=require('node:path'),crypto=require('node:crypto');
const schema=require('../schema/windows-store-selection.schema.json');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const receipts=require('../../../scripts/deploy/package-build-receipt.cjs');
const custody=require('../../../scripts/deploy/customer-controller-windows-custody.cjs');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function parseSelection(value){
 files.need(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===schema.required.slice().sort().join(','),'Closed Store selection required');
 for(const [key,rule] of Object.entries(schema.properties))files.need(rule.const?value[key]===rule.const:typeof value[key]==='string'&&new RegExp(rule.pattern).test(value[key]),'Typed Store selection required');
 return value;
}
function select(root,recordFile,recordBytes,hostBytes){
 const record=JSON.parse(recordBytes),source=receipts.sourceHead(root);
 const value=parseSelection({kind:'aglit-windows-store-package-selection-v1',sourceCommit:record.sourceCommit,version:record.version,productId:record.productId,originalHostReceiptSha256:hash(hostBytes),recordRelativePath:path.relative(root,recordFile).split(path.sep).join('/'),recordSha256:hash(recordBytes)});
 files.need(record.mode==='store'&&source===value.sourceCommit&&record.originalHostReceiptSha256===value.originalHostReceiptSha256,'Original Store producer binding required');
 const selected=path.join(root,'.deploy-state/host-app-store-package.json'),previous=files.read(selected);
 if(previous)parseSelection(JSON.parse(previous.bytes));
 const assertCurrent=()=>{
  files.need(receipts.sourceHead(root)===source&&custody.heldPrivateWindowsBytes(path.join(root,'.deploy-state/host-app-package.json'),65536).equals(hostBytes)&&custody.heldPrivateWindowsBytes(recordFile,65536).equals(recordBytes),'Original Store producer changed before selection');
 };
 assertCurrent();
 files.replace(selected,Buffer.from(JSON.stringify(value)+'\n'),previous,assertCurrent,()=>{});
 return value;
}
module.exports={parseSelection,select};
