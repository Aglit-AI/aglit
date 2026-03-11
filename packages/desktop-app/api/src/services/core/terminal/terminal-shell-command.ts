export type ShellFlavor = 'powershell' | 'cmd' | 'posix';

export const quoteShellToken = (value: string, shellFlavor: ShellFlavor = 'cmd'): string => {
  if (shellFlavor === 'powershell') {
    // PowerShell escapes embedded double-quotes with backticks, not backslashes.
    const escaped = value.replace(/`/g, '``').replace(/"/g, '`"');
    return `"${escaped}"`;
  }
  const escaped = value.replace(/"/g, '\\"');
  return `"${escaped}"`;
};

export const detectShellFlavor = (
  shellBinary?: string | null,
  platform: NodeJS.Platform = process.platform
): ShellFlavor => {
  if (platform !== 'win32') {
    return 'posix';
  }
  const normalized = (shellBinary || '').toLowerCase();
  if (normalized.includes('powershell') || normalized.includes('pwsh')) {
    return 'powershell';
  }
  return 'cmd';
};

export const formatShellInvocation = (tokens: string[], shellFlavor: ShellFlavor): string => {
  const joined = tokens.map(token => quoteShellToken(token, shellFlavor)).join(' ');
  if (shellFlavor === 'powershell') {
    return `& ${joined}`;
  }
  return joined;
};

export const getShellCommandJoiner = (shellFlavor: ShellFlavor): string => {
  if (shellFlavor === 'cmd') {
    return ' & ';
  }
  return '; ';
};

export const buildProviderLoginLaunchCommand = ({
  commandTokens,
  shellFlavor,
  providerId,
  requestedMode,
}: {
  commandTokens: string[];
  shellFlavor: ShellFlavor;
  providerId: string;
  requestedMode: 'login' | 'relogin' | null;
}): string => {
  const normalizedProvider = providerId.trim().toLowerCase();
  if (
    (normalizedProvider === 'openai' ||
      normalizedProvider === 'codex' ||
      normalizedProvider === 'copilot' ||
      normalizedProvider === 'github' ||
      normalizedProvider === 'githubcopilot') &&
    requestedMode
  ) {
    if (requestedMode === 'relogin') {
      const logoutCommand = formatShellInvocation([...commandTokens, 'logout'], shellFlavor);
      const loginCommand = formatShellInvocation([...commandTokens, 'login'], shellFlavor);
      return `${logoutCommand}${getShellCommandJoiner(shellFlavor)}${loginCommand}`;
    }
    return formatShellInvocation([...commandTokens, 'login'], shellFlavor);
  }
  return formatShellInvocation(commandTokens, shellFlavor);
};
