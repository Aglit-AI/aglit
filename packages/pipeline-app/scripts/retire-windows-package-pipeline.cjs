'use strict';
// Source preparation only. No invocation is performed by builds or API startup.
const path=require('node:path');
const {heldPrivateBytes}=require('../../../scripts/deploy/pipeline-windows-private.cjs');
const {inspectOriginalWindowsPipeline,originalWindowsRetirementBinding,retireOriginalWindowsPipeline}=require('../src/original-windows-pipeline-custody.cjs');
async function main(){
 const args=process.argv.slice(2),values={};let retire=false;
 for(let i=0;i<args.length;i++){const key=args[i];if(key==='--retire'){retire=true;continue;}if(key==='--dry-run')continue;if(!['--owner-file','--vm-name','--certificate','--expect-binding'].includes(key)||values[key]!==undefined||!args[i+1]||args[i+1].startsWith('--'))throw Error('Closed Windows pipeline retirement arguments required');values[key]=args[++i];}
 const ownerFile=values['--owner-file'];if(!ownerFile||!path.isAbsolute(ownerFile)||!values['--vm-name'])throw Error('Protected original owner scope and VM name required');
 const owner=JSON.parse(heldPrivateBytes(ownerFile,16384));
 if(retire){const result=await retireOriginalWindowsPipeline({owner,vmName:values['--vm-name'],certificatePath:values['--certificate'],expectBinding:values['--expect-binding']});console.log(JSON.stringify(result));return;}
 const value=await inspectOriginalWindowsPipeline({owner,vmName:values['--vm-name']});console.log(JSON.stringify({bindingSha256:originalWindowsRetirementBinding(value),owner:value.owner,taskState:value.taskState,enabled:value.enabled,finiteOwnerCount:value.finiteOwners.length,retired:false}));
}
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={main};
