import { CodexSecuritySettings } from '../base-codex-tool';

/**
 * Default security settings for Codex tools
 */
export const DEFAULT_CODEX_SECURITY: CodexSecuritySettings = {
  cliFlags: [
    '--scope', 'project'
  ],
  timeout: 300, // 5 minutes
  allowedCommands: [
    // File operations
    'ls', 'cat', 'head', 'tail', 'find', 'grep',
    'mkdir', 'touch', 'cp', 'mv', 'rm',
    // Git operations
    'git',
    // Package managers
    'npm', 'yarn', 'pnpm', 'bun',
    'pip', 'pip3', 'poetry',
    'composer',
    // Build tools
    'npx', 'nx', 'webpack', 'vite', 'rollup',
    'make', 'cmake',
    // Testing
    'jest', 'vitest', 'cypress', 'playwright',
    'pytest', 'phpunit',
    // Linting and formatting
    'eslint', 'prettier', 'black', 'flake8',
    // Development servers
    'serve', 'http-server',
    // Docker (limited)
    'docker-compose'
  ],
  restrictedDirectories: [
    '/etc',
    '/usr',
    '/sys',
    '/proc',
    '/boot',
    '/dev',
    '/root'
  ],
  allowFileOperations: true,
  allowGitOperations: true,
  allowNetworkAccess: false
};

/**
 * Web Development specific security settings
 */
export const WEB_DEV_SECURITY: CodexSecuritySettings = {
  ...DEFAULT_CODEX_SECURITY,
  allowedCommands: [
    ...DEFAULT_CODEX_SECURITY.allowedCommands,
    // Web-specific tools
    'node', 'nodemon', 'pm2',
    'sass', 'postcss', 'tailwind',
    'tsc', 'babel',
    // Deployment tools
    'vercel', 'netlify',
    'aws', 'gcloud', 'heroku'
  ],
  allowNetworkAccess: true, // Web dev often needs network access
  timeout: 600 // 10 minutes for longer build processes
};

/**
 * Restricted security settings for untrusted operations
 */
export const RESTRICTED_CODEX_SECURITY: CodexSecuritySettings = {
  cliFlags: [
    '--scope', 'project',
    '--read-only'
  ],
  timeout: 120, // 2 minutes
  allowedCommands: [
    'ls', 'cat', 'head', 'tail', 'find', 'grep',
    'git', 'npm'
  ],
  restrictedDirectories: [
    ...DEFAULT_CODEX_SECURITY.restrictedDirectories,
    '/home',
    '/Users'
  ],
  allowFileOperations: false,
  allowGitOperations: false,
  allowNetworkAccess: false
};

/**
 * Security validator utility class
 */
export class CodexSecurityValidator {
  /**
   * Validate command against security settings
   */
  static validateCommand(command: string, settings: CodexSecuritySettings): boolean {
    const commandParts = command.trim().split(/\s+/);
    const baseCommand = commandParts[0];

    // Check if command is in allowed list
    return settings.allowedCommands.some((allowed: string) => {
      if (allowed.includes('*')) {
        const pattern = allowed.replace(/\*/g, '.*');
        return new RegExp(`^${pattern}$`).test(baseCommand);
      }
      return baseCommand === allowed || baseCommand.endsWith(`/${allowed}`);
    });
  }

  /**
   * Validate directory access
   */
  static validateDirectory(directory: string, settings: CodexSecuritySettings): boolean {
    return !settings.restrictedDirectories.some((restricted: string) =>
      directory.startsWith(restricted)
    );
  }

  /**
   * Sanitize command arguments
   */
  static sanitizeCommand(command: string): string {
    // Remove potentially dangerous characters and sequences
    return command
      .replace(/[;&|`$(){}[\]<>]/g, '') // Remove shell metacharacters
      .replace(/\s+/g, ' ') // Normalize whitespace
      .trim();
  }

  /**
   * Build CLI flags for Codex execution
   */
  static buildCliFlags(settings: CodexSecuritySettings, additionalFlags: string[] = []): string[] {
    const flags = [...settings.cliFlags];

    // Add timeout if specified
    if (settings.timeout) {
      flags.push('--timeout', settings.timeout.toString());
    }

    // Add file operation restrictions
    if (!settings.allowFileOperations) {
      flags.push('--no-file-ops');
    }

    // Add git operation restrictions
    if (!settings.allowGitOperations) {
      flags.push('--no-git');
    }

    // Add network restrictions
    if (!settings.allowNetworkAccess) {
      flags.push('--no-network');
    }

    // Add any additional flags
    flags.push(...additionalFlags);

    return flags;
  }

  /**
   * Expand environment variables in CLI flags
   */
  static expandEnvironmentVariables(flags: string[]): string[] {
    return flags.map(flag => {
      return flag
        .replace(/\$\{([^}]+)\}/g, (match, varName) => process.env[varName] || match)
        .replace(/\$([A-Z_][A-Z0-9_]*)/g, (match, varName) => process.env[varName] || match);
    });
  }
}

/**
 * Security preset configurations
 */
export const SECURITY_PRESETS = {
  default: DEFAULT_CODEX_SECURITY,
  webdev: WEB_DEV_SECURITY,
  restricted: RESTRICTED_CODEX_SECURITY
} as const;

export type SecurityPreset = keyof typeof SECURITY_PRESETS;