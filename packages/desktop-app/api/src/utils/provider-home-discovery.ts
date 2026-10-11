import * as path from 'node:path';

export type DiscoveredProvider = 'claude' | 'codex' | 'grok' | 'gemini';
export interface ProviderHomeContext {
  userHome: string;
  appRuntimeRoot: string;
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  managed: boolean;
  isDirectory: (candidate: string) => boolean;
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
    gemini: paths.join(context.appRuntimeRoot, '.gemini'),
  };
  const resolve = (provider: DiscoveredProvider, overrides: string[], native: string): ProviderHome => {
    // Managed and guest identities must never inherit the physical user's provider accounts.
    if (context.managed) return { configDir: runtime[provider], source: 'runtime' };
    for (const key of overrides) {
      const value = context.env[key]?.trim();
      if (!value) continue;
      let candidate = absolute(value, `${provider} home`);
      // Gemini CLI treats GEMINI_CLI_HOME as HOME, not as its .gemini directory.
      if (key === 'GEMINI_CLI_HOME') candidate = paths.join(candidate, '.gemini');
      return { configDir: candidate, source: 'override' };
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
    gemini: resolve('gemini', ['GEMINI_CONFIG_DIR', 'GEMINI_CLI_HOME'], '.gemini'),
  };
}
