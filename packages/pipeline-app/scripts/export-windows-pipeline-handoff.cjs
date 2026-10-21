'use strict';
// One-time fixed operator transport export. Stdout is the private certificate,
// intended only for the existing pinned SSH pipe, never a product log/preview.
const {createOriginalWindowsPipelineCustody}=require('../src/original-windows-pipeline-custody.cjs');
async function exportOriginalWindowsPipelineHandoff(certificatePath,output=process.stdout){
 const custody=createOriginalWindowsPipelineCustody({certificatePath}),capture=await custody.captureForTransfer();
 try{capture.assert();if(capture.certificateBytes.length<1||capture.certificateBytes.length>1048576)throw Error('Bounded original handoff certificate required');await new Promise((resolve,reject)=>{output.write(capture.certificateBytes,error=>error?reject(error):resolve());});capture.assert();}
 finally{capture.certificateBytes.fill(0);capture.close();}
}
if(require.main===module){const args=process.argv.slice(2);if(args.length!==2||args[0]!=='--certificate'){console.error('Usage: export-windows-pipeline-handoff.cjs --certificate <actual-private-retirement-certificate>');process.exitCode=1;}else exportOriginalWindowsPipelineHandoff(args[1]).catch(()=>{console.error('Original physical handoff export was not positively verified');process.exitCode=1;});}
module.exports={exportOriginalWindowsPipelineHandoff};
