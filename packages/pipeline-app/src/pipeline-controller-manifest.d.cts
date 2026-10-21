import type {ControllerGenerationManifest} from './pipeline-controller-protocol.cjs';
export const TRUSTED_REPOSITORY:'git@github.com:Aglit-AI/aglit-ai.git';
export function createManifest(input:{root:string;sourceCommit:string;entry:string;files:string[]}):ControllerGenerationManifest;
export function validateManifest(input:unknown):ControllerGenerationManifest;
export function verifyManifest(root:string,input:unknown):{root:string;entry:string;manifest:ControllerGenerationManifest;manifestSha256:string};
