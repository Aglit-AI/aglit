/** Planned native publication is display metadata, never a configured runner or release report. */
export type NativeReleasePlan = {
  platforms: string[];
  canaryUrl: string;
  productionUrl: string;
  stages: { id: string; label: string }[];
};
export type PipelinePageRoute = { name: string; description: string; releasePackageName?: string; nativeRelease?: NativeReleasePlan; path: string; aliases: string[] };
