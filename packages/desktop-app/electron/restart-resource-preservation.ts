const PROVIDER_PROCESS_PATTERNS = [
  '@anthropic-ai/claude-code/cli.js',
  '@anthropic-ai/claude-code/bin/claude',
  'node_modules/.bin/claude',
  'node_modules/.bin/codex',
  '@openai/codex/bin/codex.js',
  'node_modules/.bin/gemini',
  '@google/gemini-cli/dist/index.js',
  '@google/gemini-cli/bundle/gemini.js',
  'node_modules/.bin/qwen',
  '@qwen-code/qwen-code/cli.js',
  '@qwen-code/qwen-code/bin/qwen',
  'node_modules/.bin/copilot',
  '@github/copilot/npm-loader.js',
  '@github/copilot/bin/copilot',
];

const RESTART_RESOURCE_PROCESS_PATTERNS = [
  ...PROVIDER_PROCESS_PATTERNS,
  'mcp-stdio-server',
  'standalone/mcp-stdio-server.js',
  'screen-capture-helper',
  'chrome-native-host.js',
];

const BRIDGE_RESOURCE_PROCESS_PATTERNS = [
  'mcp-stdio-server',
  'standalone/mcp-stdio-server.js',
  'screen-capture-helper',
  'chrome-native-host.js',
];

export const ORPHAN_PROCESS_PATTERNS = RESTART_RESOURCE_PROCESS_PATTERNS;

export type RestartResourceProcessEntry = {
  pid: number;
  ppid?: number;
  command: string;
  stat?: string;
};

export const normalizeProcessCommand = (command: string): string =>
  (command || '').toLowerCase().replace(/\\/g, '/');

const parseEarlyBoolEnv = (value: string | undefined, defaultValue = false): boolean => {
  if (typeof value !== 'string') {
    return defaultValue;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return defaultValue;
  }
  if (['1', 'true', 'yes', 'on'].includes(normalized)) {
    return true;
  }
  if (['0', 'false', 'no', 'off'].includes(normalized)) {
    return false;
  }
  return defaultValue;
};

export const shouldPreserveRestartResourcesOnAppRestart = (): boolean => {
  const managedDefault =
    process.env.AGLIT_MANAGED_DEVICE === '1' || process.env.AGLIT_SUPERVISED_GENERATION === '1';
  return parseEarlyBoolEnv(
    process.env.AGLIT_PRESERVE_RESTART_RESOURCES_ON_APP_RESTART,
    managedDefault
  );
};

export const isProviderProcessCommand = (command: string): boolean => {
  const normalized = normalizeProcessCommand(command);
  if (PROVIDER_PROCESS_PATTERNS.some(pattern => normalized.includes(pattern))) {
    return true;
  }

  // Root Codex sessions can be launched from the managed/global native binary with top-level
  // configuration flags before the resume command (for example `/bin/codex -c ... resume`).
  // Their MCP stdio child is just as live as a task provider's `codex exec` child. Recognize the
  // executable basename rather than only one subcommand shape, otherwise the restart-resource
  // reaper eventually kills the root session's healthy MCP bridge and Codex reports a permanent
  // `Transport closed` for the rest of that chat.
  if (/(?:^|\s)(?:[^\s]*[\\/])?codex(?:\.exe)?(?:\s|$)/i.test(command)) {
    return true;
  }

  // Codex uses a small Node launcher which then execs the platform-native binary. MCP stdio is
  // parented by that native process, not by the launcher. Treat the native `codex exec` process as
  // a provider owner so the periodic stale-resource reaper never kills a live task's MCP child.
  // Keep this command-shaped: a path that merely contains "codex" is not sufficient.
  return /(?:^|[\s/\\])codex(?:\.exe)?\s+exec(?:\s|$)/i.test(command);
};

export const isRestartResourceProcessCommand = (command: string): boolean => {
  const normalized = normalizeProcessCommand(command);
  return RESTART_RESOURCE_PROCESS_PATTERNS.some(pattern => normalized.includes(pattern));
};

export const isBridgeResourceProcessCommand = (command: string): boolean => {
  const normalized = normalizeProcessCommand(command);
  return BRIDGE_RESOURCE_PROCESS_PATTERNS.some(pattern => normalized.includes(pattern));
};

export const isMcpStdioProcessCommand = (command: string): boolean => {
  const normalized = normalizeProcessCommand(command);
  return (
    normalized.includes('mcp-stdio-server') || normalized.includes('standalone/mcp-stdio-server.js')
  );
};

export const isDeployMcpCanaryProcessCommand = (command: string): boolean => {
  if (!isMcpStdioProcessCommand(command)) {
    return false;
  }

  const normalized = normalizeProcessCommand(command);
  return (
    normalized.includes('--deploy-canary') ||
    /(?:^|\s)--session-id(?:=|\s+)deploy-mcp-canary-[^\s]+/i.test(normalized)
  );
};

export const isPreservedProviderProcessCommand = (command: string): boolean =>
  shouldPreserveRestartResourcesOnAppRestart() && isProviderProcessCommand(command);

export const isPreservedRestartResourceProcessCommand = (command: string): boolean =>
  shouldPreserveRestartResourcesOnAppRestart() && isRestartResourceProcessCommand(command);

export const isLiveProcessStat = (stat: string | undefined): boolean => {
  const normalized = (stat || '').trim().toUpperCase();
  return !normalized.includes('Z');
};

export const hasLiveProviderProcess = (entries: RestartResourceProcessEntry[]): boolean =>
  entries.some(entry => isProviderProcessCommand(entry.command) && isLiveProcessStat(entry.stat));

export const selectStaleBridgeResourcePids = (entries: RestartResourceProcessEntry[]): number[] => {
  const liveProviderPids = new Set(
    entries
      .filter(entry => isProviderProcessCommand(entry.command) && isLiveProcessStat(entry.stat))
      .map(entry => entry.pid)
  );

  return entries
    .filter(entry => isLiveProcessStat(entry.stat))
    .filter(entry => isBridgeResourceProcessCommand(entry.command))
    .filter(entry => {
      if (isMcpStdioProcessCommand(entry.command)) {
        // Runtime promotion owns this short-lived process directly. Its parent is the stable
        // supervisor rather than a provider, so the ordinary provider-parent test would reap it
        // while the promotion gate is still waiting for initialize/tools/call. The supervisor
        // closes stdin and terminates the canary after verification.
        if (isDeployMcpCanaryProcessCommand(entry.command)) {
          return false;
        }
        // The stdio bridge belongs to exactly one provider process. Preserve it only while that
        // parent is still a live provider; after provider replacement its inherited stdin can
        // never be rebound, so retaining it only leaves a dead "Transport closed" endpoint.
        return entry.ppid === undefined || !liveProviderPids.has(entry.ppid);
      }
      return liveProviderPids.size === 0;
    })
    .map(entry => entry.pid);
};
