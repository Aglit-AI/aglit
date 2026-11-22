export function serveProject(config: {
  binary: string; root: string; share: string; user: string; password: string;
  platform: string; excludes: string[]; port?: number;
}): Promise<{ port: number; close(): Promise<unknown>; closed: Promise<unknown> }>;
