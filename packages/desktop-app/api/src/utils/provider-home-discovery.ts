import * as path from 'node:path';

export type DiscoveredProvider = 'claude' | 'codex' | 'grok';
export interface ProviderHomeContext {
  userHome: string;
  appRuntimeRoot: string;
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  managed: boolean;
  isDirectory: (candidate: string) => boolean;
  /** Existence only; never read. */
  isFile?: (candidate: string) => boolean;
}
export interface ProviderHome {
  configDir: string;
  source: 'override' | 'user' | 'runtime';
}

/** Resolve a bounded list of known directories. Never enumerate or read account data. */
export function discoverProviderHomes(context: ProviderHomeContext): Record<DiscoveredProvider, ProviderHome> {
  const paths = context.platform === 'win32' ? path.win32 : path.posix;
  const absolute = (value: string, label: string): string => {
    const expanded = value === '~' ? context.userHome
      : /^~[\\/]/.test(value) ? paths.join(context.userHome, value.slice(2)) : value;
    if (!expanded || !paths.isAbsolute(expanded) || expanded.includes('\0') ||
        (context.platform === 'win32' && !/^(?:[a-zA-Z]:[\\/]|\\\\[^\\]+\\[^\\]+)/.test(expanded))) {
      throw new Error(`Absolute ${label} required`);
    }
    return paths.normalize(expanded);
  };
  absolute(context.userHome, 'user home');
  absolute(context.appRuntimeRoot, 'runtime root');
  const runtime = {
    claude: paths.join(context.appRuntimeRoot, 'claude'),
    codex: paths.join(context.appRuntimeRoot, 'codex-home', '.codex'),
    grok: paths.join(context.appRuntimeRoot, 'grok-home'),
  };
  const resolve = (provider: DiscoveredProvider, overrides: string[], native: string): ProviderHome => {
    // Managed and guest identities must never inherit the physical user's provider accounts.
    if (context.managed) return { configDir: runtime[provider], source: 'runtime' };
    for (const key of overrides) {
      const value = context.env[key]?.trim();
      if (!value) continue;
      const candidate = absolute(value, `${provider} home`);
      return { configDir: candidate, source: 'override' };
    }
    // The app's own Codex sign-in always writes the runtime home. Once that home
    // holds a login, it is the account chosen here and wins over an older CLI
    // login in ~/.codex, which may be expired or owned by another Aglit app.
    if (provider === 'codex' && context.isFile?.(paths.join(runtime.codex, 'auth.json'))) {
      return { configDir: runtime.codex, source: 'runtime' };
    }
    const candidate = paths.join(context.userHome, native);
    return context.isDirectory(candidate)
      ? { configDir: candidate, source: 'user' }
      : { configDir: runtime[provider], source: 'runtime' };
  };
  return {
    claude: resolve('claude', ['CLAUDE_CONFIG_DIR'], '.claude'),
    codex: resolve('codex', ['CODEX_HOME'], '.codex'),
    grok: resolve('grok', ['GROK_HOME'], '.grok'),
  };
}
