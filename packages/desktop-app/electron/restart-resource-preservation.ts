const PROVIDER_PROCESS_PATTERNS = [
  '@anthropic-ai/claude-code/cli.js',
  '@anthropic-ai/claude-code/bin/claude',
  'node_modules/.bin/claude',
  'node_modules/.bin/codex',
  '@openai/codex/bin/codex.js',
  'node_modules/.bin/qwen',
  '@qwen-code/qwen-code/cli.js',
  '@qwen-code/qwen-code/bin/qwen',
  'node_modules/.bin/copilot',
  '@github/copilot/npm-loader.js',
  '@github/copilot/bin/copilot',
  'node_modules/.bin/grok',
  '/.grok/bin/grok',
];

const RESTART_RESOURCE_PROCESS_PATTERNS = ['screen-capture-helper', 'chrome-native-host.js'];

const BRIDGE_RESOURCE_PROCESS_PATTERNS = ['screen-capture-helper', 'chrome-native-host.js'];

export const isPersistentScreenCaptureProcess = (command: string): boolean =>
  /screen-capture-helper(?:["']?) --capture-service (?:production|staging|dev)(?:\s|$)/.test(command);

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
  return parseEarlyBoolEnv(
    process.env.AGLIT_PRESERVE_RESTART_RESOURCES_ON_APP_RESTART,
    process.env.AGLIT_SUPERVISED_GENERATION === '1'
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
  return !isPersistentScreenCaptureProcess(normalized) && RESTART_RESOURCE_PROCESS_PATTERNS.some(pattern => normalized.includes(pattern));
};

export const isBridgeResourceProcessCommand = (command: string): boolean => {
  const normalized = normalizeProcessCommand(command);
  return !isPersistentScreenCaptureProcess(normalized) && BRIDGE_RESOURCE_PROCESS_PATTERNS.some(pattern => normalized.includes(pattern));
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
    // Screen Control clients belong to their caller even between chat turns.
    // macOS reparents orphaned helpers to launchd. Losing the last provider
    // alone must never tear down a live desktop's capture and input channels.
    .filter(entry =>
      process.platform !== 'darwin' ||
      entry.ppid === 1 ||
      !/screen-capture-helper["']?\s+--capture-connect(?:\s|$)/i.test(entry.command)
    )
    .filter(() => liveProviderPids.size === 0)
    .map(entry => entry.pid);
};
