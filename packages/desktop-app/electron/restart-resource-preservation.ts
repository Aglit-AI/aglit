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
    process.env.AGLIT_MANAGED_DEVICE === '1' ||
    process.env.AGLIT_SUPERVISED_GENERATION === '1' ||
    Boolean(process.env.AGLIT_DEPLOY_GENERATION_ID?.trim());
  return parseEarlyBoolEnv(
    process.env.AGLIT_PRESERVE_RESTART_RESOURCES_ON_APP_RESTART ??
      process.env.AGLIT_PRESERVE_TOOL_RESOURCES_ON_APP_RESTART ??
      process.env.AGLIT_PRESERVE_PROVIDERS_ON_APP_RESTART ??
      process.env.AGLIT_PRESERVE_CODEX_ON_APP_RESTART,
    managedDefault
  );
};

export const isProviderProcessCommand = (command: string): boolean => {
  const normalized = normalizeProcessCommand(command);
  return PROVIDER_PROCESS_PATTERNS.some(pattern => normalized.includes(pattern));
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
    normalized.includes('mcp-stdio-server') ||
    normalized.includes('standalone/mcp-stdio-server.js')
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
  if (hasLiveProviderProcess(entries)) {
    return [];
  }

  return entries
    .filter(entry => isLiveProcessStat(entry.stat))
    .filter(entry => isBridgeResourceProcessCommand(entry.command))
    // MCP stdio lifetime belongs to its CLI parent. It exits when stdin closes and must
    // remain alive across desktop generation changes even when no provider CLI is visible.
    .filter(entry => !isMcpStdioProcessCommand(entry.command))
    .map(entry => entry.pid);
};
