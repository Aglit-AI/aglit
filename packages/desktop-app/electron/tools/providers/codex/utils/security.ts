export interface CodexSecuritySettings {
  cliFlags: string[];
  timeout: number;
  allowedCommands: string[];
  restrictedDirectories: string[];
  allowFileOperations: boolean;
  allowGitOperations: boolean;
  allowNetworkAccess: boolean;
}

export const DEFAULT_CODEX_SECURITY: CodexSecuritySettings = {
  cliFlags: ['--scope', 'project'],
  timeout: 300,
  allowedCommands: ['npm', 'pnpm', 'yarn', 'git', 'node'],
  restrictedDirectories: ['/etc', '/usr', '/sys'],
  allowFileOperations: true,
  allowGitOperations: true,
  allowNetworkAccess: false,
};

export const WEB_DEV_SECURITY: CodexSecuritySettings = {
  ...DEFAULT_CODEX_SECURITY,
  cliFlags: ['--scope', 'web-dev'],
  timeout: 600,
  allowedCommands: [...DEFAULT_CODEX_SECURITY.allowedCommands, 'webpack', 'vite', 'next'],
  allowNetworkAccess: true,
};

export const RESTRICTED_CODEX_SECURITY: CodexSecuritySettings = {
  cliFlags: ['--scope', 'restricted'],
  timeout: 120,
  allowedCommands: ['ls', 'cat'],
  restrictedDirectories: DEFAULT_CODEX_SECURITY.restrictedDirectories,
  allowFileOperations: false,
  allowGitOperations: false,
  allowNetworkAccess: false,
};

export const SECURITY_PRESETS: Record<'default' | 'webdev' | 'restricted', CodexSecuritySettings> =
  {
    default: DEFAULT_CODEX_SECURITY,
    webdev: WEB_DEV_SECURITY,
    restricted: RESTRICTED_CODEX_SECURITY,
  };

const wildcardToRegExp = (pattern: string): RegExp => {
  const escaped = pattern.replace(/[-/\\^$+?.()|[\]{}]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
};

const normalizeCommandToken = (command: string): string => {
  if (!command) {
    return '';
  }
  const normalized = command.split(/\s+/)[0];
  return normalized?.split('/').pop() ?? '';
};

export class CodexSecurityValidator {
  static validateCommand(command: string, settings: CodexSecuritySettings): boolean {
    const sanitized = this.sanitizeCommand(command);
    if (!sanitized) {
      return false;
    }

    const normalized = normalizeCommandToken(sanitized);
    return settings.allowedCommands.some(pattern => wildcardToRegExp(pattern).test(normalized));
  }

  static validateDirectory(targetPath: string, settings: CodexSecuritySettings): boolean {
    if (!targetPath) {
      return true;
    }

    const normalizedTarget = targetPath.trim();
    return !settings.restrictedDirectories.some(
      restricted => normalizedTarget === restricted || normalizedTarget.startsWith(`${restricted}/`)
    );
  }

  static sanitizeCommand(command: string): string {
    if (!command) {
      return '';
    }

    return command
      .replace(/[`$]/g, ' ')
      .replace(/&&|\|\|/g, ' ')
      .replace(/[;|]/g, ' ')
      .replace(/\$\((.*?)\)/g, ' $1 ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  static buildCliFlags(settings: CodexSecuritySettings, additionalFlags: string[] = []): string[] {
    const flags = [...settings.cliFlags];
    flags.push('--timeout', String(settings.timeout));

    if (!settings.allowFileOperations) {
      flags.push('--no-file-ops');
    }
    if (!settings.allowGitOperations) {
      flags.push('--no-git');
    }
    if (!settings.allowNetworkAccess) {
      flags.push('--no-network');
    }

    return [...flags, ...additionalFlags];
  }

  static expandEnvironmentVariables(flags: string[]): string[] {
    return flags.map(flag =>
      flag.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (match, variable) => {
        const value = process.env[variable];
        return value !== undefined ? value : match;
      })
    );
  }
}
