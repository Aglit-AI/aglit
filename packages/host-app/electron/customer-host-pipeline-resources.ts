import path from 'node:path';
import {createHash} from 'node:crypto';
import {generationPrivateRead} from './customer-host-generation-native';
import {isPrivateCustomerProfile} from './customer-host-package';

declare const __AGLIT_PHYSICAL_PIPELINE_RESOURCES__:unknown;
const names=['physical-pipeline-executor.cjs','physical-pipeline-host-worker.js','physical-pipeline-resources/device-pipeline-command.js','physical-pipeline-resources/original-windows-handoff-install.js','physical-pipeline-resources/original-windows-handoff-install.js.gz','physical-pipeline-resources/create-task-worktree.py','physical-pipeline-resources/task-worktree-profile.json'];
const sha=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
/** The public signed Host contains only exact resource digests. Original-only
 * code is installed privately by the guarded operator handoff, never downloaded
 * by this loader or reconstructed from an exchange/poll/certificate payload. */
export async function admitCustomerHostPipelineResources(profile:string,assertOwner:()=>Promise<void>):Promise<string>{
  if(process.platform!=='win32'||process.arch!=='x64'||!isPrivateCustomerProfile(profile)||typeof __AGLIT_PHYSICAL_PIPELINE_RESOURCES__==='undefined')throw Error('Original native Host resources required');
  const value=__AGLIT_PHYSICAL_PIPELINE_RESOURCES__ as {version?:number;files?:{path:string;sha256:string;bytes:number}[]};
  if(value?.version!==1||!Array.isArray(value.files)||value.files.length!==names.length||Object.keys(value).sort().join(',')!=='files,version')throw Error('Closed original Host resources required');
  let total=0;for(const row of value.files){
    if(!row||Object.keys(row).sort().join(',')!=='bytes,path,sha256'||!names.includes(row.path)||!Number.isSafeInteger(row.bytes)||row.bytes<1||row.bytes>32*1024*1024||!/^[a-f0-9]{64}$/.test(row.sha256))throw Error('Bounded private Host resource required');
    total+=row.bytes;
  }
  if(total>64*1024*1024||new Set(value.files.map(row=>row.path)).size!==names.length)throw Error('Exact Host resource closure required');
  const recipe={version:1,files:value.files.slice().sort((a,b)=>a.path.localeCompare(b.path))},digest=sha(JSON.stringify(recipe));
  await assertOwner();
  const directory=path.join(profile,'pipelines','native-resources',digest),manifest=generationPrivateRead(path.join(directory,'manifest.json'),65536);
  if(!manifest.equals(Buffer.from(JSON.stringify(recipe)+'\n')))throw Error('Reviewed private native resource manifest differs');
  for(const row of recipe.files){await assertOwner();const bytes=generationPrivateRead(path.join(directory,row.path),32*1024*1024);if(bytes.length!==row.bytes||sha(bytes)!==row.sha256)throw Error('Installed private native resource differs');}
  await assertOwner();return path.join(directory,'physical-pipeline-host-worker.js');
}
