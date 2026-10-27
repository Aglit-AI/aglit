import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import type {ControllerCandidate} from '@aglit-ai/pipeline-app/controller-supervisor';
import {verifyManifest} from '@aglit-ai/pipeline-app/controller-manifest';
import type {createLegacyPipelineCustody} from '@aglit-ai/pipeline-app/legacy-custody';
import type {createLegacyPipelineRemoteEvidenceReader} from '@aglit-ai/pipeline-app/legacy-remote-evidence';
import type {readOriginalAgleLaunchContextPolicy} from '@aglit-ai/pipeline-app/original-launch-context';
import {getInstalledControllerCandidate,holdInstalledControllerCandidate} from './pipeline-controller-installed';
import {originalControllerSourceDirectory} from '@aglit-ai/pipeline-app/legacy-custody';

type Hooks={
 custody:ReturnType<typeof createLegacyPipelineCustody>;
 evidence:ReturnType<typeof createLegacyPipelineRemoteEvidenceReader>;
 readCommandContext:typeof readOriginalAgleLaunchContextPolicy;
};
const privateEntry='packages/pipeline-app/src/legacy-pipeline-private-parent.cjs';
/** Only the real installed native candidate may supply private hooks. The
 * original key-bound machine identity and existing custody policy still apply. */
export async function loadPrivatePipelineParent(candidate:ControllerCandidate,deviceId:string){
 if(process.platform!=='darwin'||process.getuid?.()!==501||deviceId!=='6274c588cc041450')throw Error('Original source parent unavailable');
 originalControllerSourceDirectory();
 const installed=await getInstalledControllerCandidate();
 const expected=installed.root;
 if(candidate.root!==expected||fs.realpathSync(expected)!==expected||JSON.stringify(candidate.manifest)!==JSON.stringify(installed.manifest)||!candidate.manifest.files.some(file=>file.path===privateEntry))throw Error('Canonical installed private controller closure required');
 const held=await holdInstalledControllerCandidate(candidate);
 try{
  verifyManifest(expected,candidate.manifest,{nativeCustody:held});
  const entry=path.join(expected,privateEntry);
  const loaded=createRequire(entry)(entry) as {createOriginalPipelineParentHooks:(deviceId:string)=>Hooks};
  const hooks=loaded.createOriginalPipelineParentHooks(deviceId);
  held.assertCurrent();
  return {hooks,close:()=>held.close()};
 }catch(error){await held.close();throw error;}
}
