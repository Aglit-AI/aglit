'use strict';
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');

// Only the original producer's unsigned, unsealed App may be changed here.
function sharePackagedMacInputs(context){
 if(process.platform!=='darwin'||context.electronPlatformName!=='darwin')return {skipped:'non-darwin'};
 if(!process.env.AGLIT_PACKAGE_BUILD_RESERVATION)return {skipped:'legacy-build'};
 const root=path.resolve(__dirname,'../../../..');
 const lifecycle=require('../../../../scripts/deploy/package-output-lifecycle.cjs');
 const allocations=require('../../../../scripts/deploy/package-output-allocation.cjs');
 const files=require('../../../../scripts/deploy/package-receipt-files.cjs');
 const reference=lifecycle.parseReference(process.env.AGLIT_PACKAGE_BUILD_RESERVATION);
 const c=lifecycle.context(reference,{sourceRoot:root});
 if(!c)return {skipped:'legacy-build'};
 const a=allocations.original(c.capsule,c.record.allocationSha256);
 const product=context.packager?.appInfo?.productFilename;
 files.need(c.record.packageName==='desktop-app'&&a.sourceRoot===root&&typeof product==='string'
  &&product.length>0&&path.basename(product)===product&&!/[\x00-\x1f\x7f]/.test(product),'Original Desktop App producer required');
 const out=path.resolve(context.appOutDir),app=path.join(out,product+'.app');
 files.need(path.dirname(out)===a.outputs.outputDirectory&&/^mac(?:-(?:arm64|x64))?$/.test(path.basename(out)),
  'Exact original Desktop App output stage required');
 const guard=()=>{files.need(!fs.existsSync(path.join(c.capsule,'native-output-custody.json')),'Sealed App input sharing is forbidden');lifecycle.assertAllocation(reference);};
 guard();
 const result=JSON.parse(execFileSync('/usr/bin/python3',[path.join(__dirname,'native-packaged-input-sharing.py'),path.join(root,'packages/desktop-app'),app],
  {encoding:'utf8',timeout:150000,maxBuffer:32768,stdio:['ignore','pipe','pipe'],env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}}));
 guard();
 files.need(result.kind==='aglit-fresh-packaged-input-sharing-v1'&&result.version===1&&result.method==='native-fclonefileat'
  &&result.transientBuilderCopyAvoided===false&&result.sealedExistingAppRepair===false&&Array.isArray(result.records)
  &&result.records.length>0&&result.records.length<=20&&result.records.some(r=>r.relative==='dist-electron/runtime/node')
  &&result.records.every(r=>['native-clone','already-shared'].includes(r.state)&&r.privateAfterBytes===0),
  'Native final App input sharing result invalid');
 return result;
}
module.exports={sharePackagedMacInputs};
