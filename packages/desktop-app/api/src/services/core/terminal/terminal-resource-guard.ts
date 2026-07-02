export interface TerminalCommandResourceRisk {
  blocked: boolean;
  reason?: string;
}

const EXPENSIVE_TERMINAL_COMMAND_OVERRIDE = 'AGLIT_ALLOW_EXPENSIVE_TERMINAL_COMMANDS=1';
const UNSAFE_BROWSER_LAUNCH_OVERRIDE = 'AGLIT_ALLOW_TERMINAL_BROWSER_LAUNCH=1';

const normalizeTerminalCommandForRiskCheck = (command: string): string =>
  command
    .replace(/\\\s*\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export const assessTerminalCommandResourceRisk = (
  command: string
): TerminalCommandResourceRisk => {
  if (process.env.AGLIT_ALLOW_EXPENSIVE_TERMINAL_COMMANDS === '1') {
    return { blocked: false };
  }

  const normalized = normalizeTerminalCommandForRiskCheck(command);
  if (!normalized) {
    return { blocked: false };
  }

  const lower = normalized.toLowerCase();
  const runtimeTreePattern =
    /(?:~\/\.aglit-ai|\/users\/[^'"`\s]+\/\.aglit-ai|~\/library\/application support\/aglit ai(?: \(dev\))?|\/users\/[^'"`\n]+\/library\/application support\/aglit ai(?: \(dev\))?|\/applications\/\.aglit-deploys)/i;

  if (
    process.env.AGLIT_ALLOW_TERMINAL_BROWSER_LAUNCH !== '1' &&
    (/(?:^|[;&|]\s*|\b)(?:open)(?:\s+(?:-[^\s]+\s+)*)?(?:(?:['"]?https?:\/\/)|(?:-a\s+['"]?(?:google\s+chrome|chrome)['"]?))/i.test(
      normalized
    ) ||
      /\bosascript\b[\s\S]*(?:google chrome|chrome)[\s\S]*(?:open location|activate|make new tab|set url)/i.test(
        normalized
      ) ||
      /(?:google chrome(?:\.app)?\/contents\/macos\/google chrome|\bgoogle-chrome(?:-stable)?\b|\bchrome\.exe\b)/i.test(
        normalized
      ))
  ) {
    return {
      blocked: true,
      reason:
        `Blocked terminal-driven browser launch because it can select the wrong Chrome profile/window. Use the browser tool to claim or navigate the existing session, or set ${UNSAFE_BROWSER_LAUNCH_OVERRIDE} when intentionally debugging OS-level browser launch behavior.`,
    };
  }

  if (
    /\bdu\b/.test(lower) &&
    (runtimeTreePattern.test(normalized) ||
      /(?:^|\s)\/users(?:\s|$|\/)/i.test(normalized) ||
      /library\/application support/i.test(normalized))
  ) {
    return {
      blocked: true,
      reason:
        `Blocked broad disk-usage scan over Aglit/runtime state. Use a tightly scoped path, bounded output, or set ${EXPENSIVE_TERMINAL_COMMAND_OVERRIDE} for intentional maintenance.`,
    };
  }

  if (
    /\bgit\s+(?:-[^\s]+\s+)*log\b/i.test(normalized) &&
    /\s-g\s+|\s-g(?=["'])/i.test(` ${normalized}`) &&
    /\s-p(?:\s|$)/i.test(normalized) &&
    /(?:--branches|--tags|--all|--remotes)/i.test(normalized)
  ) {
    return {
      blocked: true,
      reason:
        `Blocked full-history patch search because it can saturate CPU and disk during live streams. Search current files with bounded rg, or set ${EXPENSIVE_TERMINAL_COMMAND_OVERRIDE} for intentional maintenance.`,
    };
  }

  if (
    /\brm\s+(?:-[^\s]*r[^\s]*f|-[^\s]*f[^\s]*r)\b/i.test(normalized) &&
    /\/applications\/\.aglit-deploys\/(?:generations|backups)/i.test(normalized)
  ) {
    return {
      blocked: true,
      reason:
        `Blocked manual recursive deletion of managed deploy generations/backups while the desktop runtime may be live. Use the managed deploy cleanup path, or set ${EXPENSIVE_TERMINAL_COMMAND_OVERRIDE} for intentional maintenance.`,
    };
  }

  return { blocked: false };
};
