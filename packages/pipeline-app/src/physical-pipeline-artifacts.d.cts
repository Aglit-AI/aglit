export interface PhysicalPipelineArtifactCompiler {
  build(options: any): Promise<any>;
}
export interface PhysicalPipelineArtifactPlugin {
  name: string;
  setup(build: any): void | Promise<void>;
}
export interface CompiledPhysicalPipelineArtifacts {
  files: Array<{path: string; bytes: Buffer; sha256: string}>;
  /** Exact flattened esbuild input keys plus the two raw resource source paths. */
  inputs: string[];
  /** Unmodified esbuild metafile for each compiled output resource path. */
  metafile: Record<string, any>;
}
/** Source-only write:false compilation. Resource callback receives scripts/dev/... paths. */
export function compilePhysicalPipelineArtifacts(input: {
  repo: string;
  plugins?: PhysicalPipelineArtifactPlugin[];
  readResource?: (relativePath: string) => Uint8Array | Promise<Uint8Array>;
  esbuild?: PhysicalPipelineArtifactCompiler;
  nodePaths?: string[];
}): Promise<CompiledPhysicalPipelineArtifacts>;
export function buildPhysicalPipelineArtifacts(input: {
  sourceRoot: string;
  outputDirectory: string;
  esbuild?: PhysicalPipelineArtifactCompiler;
  nodePaths?: string[];
}): Promise<{version: 1; kind: 'aglit-physical-pipeline-artifacts-v1'; files: Array<{path: string; bytes: number; sha256: string}>}>;
