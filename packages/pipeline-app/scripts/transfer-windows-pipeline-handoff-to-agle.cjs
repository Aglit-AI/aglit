#!/usr/bin/env node
'use strict';
// Explicit original operator command; never called by a viewer or polling loop.
const {transferOriginalWindowsHandoffToAgle}=require('../src/original-windows-agle-receipt.cjs');
async function main(){
 const args=process.argv.slice(2);
 if(args.length!==4||args[0]!=='--exporter'||args[2]!=='--expect-exporter-sha256')throw Error('Usage: transfer-windows-pipeline-handoff-to-agle.cjs --exporter <reviewed-standalone-export.cjs> --expect-exporter-sha256 <reviewed-sha256>');
 const result=await transferOriginalWindowsHandoffToAgle({exporterFile:args[1],exporterSha256:args[3]});
 console.log(JSON.stringify({destinationDeviceId:'6274c588cc041450',sourceDeviceId:result.owner.deviceId,certificateSha256:result.certificateSha256,installedReceiptSha256:result.installedReceiptSha256}));
}
main().catch(()=>{console.error('Original private Windows-to-Agle handoff transfer did not complete; inspect actual custody before retrying');process.exitCode=1;});
