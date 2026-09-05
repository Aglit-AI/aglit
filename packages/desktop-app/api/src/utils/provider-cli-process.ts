import path from 'path';

const PROVIDER_EXECUTABLE_NAMES = new Set(['claude', 'codex', 'copilot', 'gemini', 'grok', 'qwen']);

const NODE_EXECUTABLE_NAMES = new Set(['node', 'node.exe']);

const PROVIDER_SCRIPT_PATHS = [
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
  'node_modules/.bin/grok',
  '/.grok/bin/grok',
];

const firstCommandToken = (command: string): string | null => {
  const trimmed = command.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith('"')) {
    const end = trimmed.indexOf('"', 1);
    return end > 1 ? trimmed.slice(1, end) : null;
  }
  if (trimmed.startsWith("'")) {
    const end = trimmed.indexOf("'", 1);
    return end > 1 ? trimmed.slice(1, end) : null;
  }
  const token = trimmed.split(/\s+/, 1)[0];
  return token || null;
};

const restAfterFirstToken = (command: string): string => {
  const trimmed = command.trim();
  if (trimmed.startsWith('"')) {
    const end = trimmed.indexOf('"', 1);
    return end > 1 ? trimmed.slice(end + 1).trim() : '';
  }
  if (trimmed.startsWith("'")) {
    const end = trimmed.indexOf("'", 1);
    return end > 1 ? trimmed.slice(end + 1).trim() : '';
  }
  return trimmed.replace(/^\S+\s*/, '');
};

const executableBasename = (filePath: string): string =>
  path
    .basename(filePath.replace(/\\/g, '/'))
    .toLowerCase()
    .replace(/\.(exe|cmd|bat|js|mjs|cjs)$/i, '');

/**
 * True when `ps` command text is a Grok/Codex/Claude/Gemini/Qwen/Copilot CLI.
 * Matches the executable basename (or `node <script>` whose basename is that CLI),
 * not an arbitrary argument that happens to mention the same word.
 */
export const isProviderCliCommand = (command: string): boolean => {
  const first = firstCommandToken(command);
  if (!first) {
    return false;
  }
  let executable = first;
  if (NODE_EXECUTABLE_NAMES.has(executableBasename(first))) {
    const script = firstCommandToken(restAfterFirstToken(command));
    if (script) {
      executable = script;
    }
  }
  if (PROVIDER_EXECUTABLE_NAMES.has(executableBasename(executable))) {
    return true;
  }
  const normalized = command.trim().toLowerCase().replace(/\\/g, '/');
  return PROVIDER_SCRIPT_PATHS.some(fragment => normalized.includes(fragment));
};
