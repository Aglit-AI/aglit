export function assertProjectRoot(root: string): Promise<void>;
export function serveProject(config: {
  binary: string; root: string; share: string; user: string; password: string;
  platform: string; excludes: string[]; port?: number; signal?: AbortSignal;
}): Promise<{ port: number; close(): Promise<unknown>; closed: Promise<unknown> }>;
