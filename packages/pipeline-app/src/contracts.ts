/** Planned native publication is display metadata, never a configured runner or release report. */
export type NativeReleasePlan = {
  platforms: string[];
  canaryUrl: string;
  productionUrl: string;
  stages: { id: string; label: string; description: string }[];
};
export type ReleaseResource = { id: string; name: string; stage: 'canary' | 'production'; provider: string; integration?: string; deployStage?: string; url?: string };
export type MobileReleasePlan = { platforms: { id: 'ios' | 'android'; name: string; stagingStage: 'testflight' | 'internal'; productionStage: 'production'; stagingResource: 'testflight' | 'android-internal'; productionResource: 'app-store' | 'google-play' }[] };
export type WorkflowDefinition = { id: string; name: string };
export type PipelinePageRoute = { name: string; description: string; releasePackageName?: string; nativeRelease?: NativeReleasePlan; mobileRelease?: MobileReleasePlan; releaseResources?: ReleaseResource[]; workflowDefinitions?: WorkflowDefinition[]; path: string; aliases: string[] };
