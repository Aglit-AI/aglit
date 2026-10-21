import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import type {ControllerCandidate} from '@aglit-ai/pipeline-app/controller-supervisor';
import {verifyManifest} from '@aglit-ai/pipeline-app/controller-manifest';
import type {createLegacyPipelineCustody} from '@aglit-ai/pipeline-app/legacy-custody';
import type {createLegacyPipelineRemoteEvidenceReader} from '@aglit-ai/pipeline-app/legacy-remote-evidence';
import type {readOriginalAgleLaunchContextPolicy} from '@aglit-ai/pipeline-app/original-launch-context';
import {holdControllerGenerationFiles} from './pipeline-controller-installed';

type Hooks={
 custody:ReturnType<typeof createLegacyPipelineCustody>;
 evidence:ReturnType<typeof createLegacyPipelineRemoteEvidenceReader>;
 readCommandContext:typeof readOriginalAgleLaunchContextPolicy;
};
const privateEntry='packages/pipeline-app/src/legacy-pipeline-private-parent.cjs';
/** Only called with the result of our fixed, key-bound controller source
 * preparer, never a registered repository or browser-supplied candidate. */
export async function loadPrivatePipelineParent(candidate:ControllerCandidate,stateRoot:string,deviceId:string){
 if(process.platform!=='darwin'||process.getuid?.()!==501||deviceId!=='6274c588cc041450')throw Error('Original source parent unavailable');
 const expected=path.resolve(stateRoot,'controller-generations',candidate.manifest.sourceCommit,'source');
 if(candidate.root!==expected||fs.realpathSync(expected)!==expected||!candidate.manifest.files.some(file=>file.path===privateEntry))throw Error('Canonical private controller closure required');
 const held=await holdControllerGenerationFiles(candidate);
 try{
  verifyManifest(expected,candidate.manifest,{nativeCustody:held});
  const entry=path.join(expected,privateEntry);
  const loaded=createRequire(entry)(entry) as {createOriginalPipelineParentHooks:(deviceId:string)=>Hooks};
  const hooks=loaded.createOriginalPipelineParentHooks(deviceId);
  held.assertCurrent();
  return {hooks,close:()=>held.close()};
 }catch(error){await held.close();throw error;}
}
