export function resolveViteWorktreeConfig(
  packageRoot: string,
  surface: 'desktop' | 'app' | 'web',
  env: Record<string, string | undefined>,
  defaultPort: number
): {
  root: string;
  envDir: string;
  cacheDir: string;
  server: { port: number; strictPort: true };
};
