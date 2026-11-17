import type { ToolExecutionRecord } from '@aglit-ai/types';

// Helper to extract the language from a file path
export const getLanguageFromPath = (filePath: string | null | undefined): string | null => {
  if (!filePath) return null;
  const name = filePath.split(/[?#]/, 1)[0].split(/[\\/]/).pop()?.toLowerCase();
  const ext = name?.split('.').pop();
  if (!ext) return null;

  const extMap: Record<string, string> = {
    ts: 'typescript',
    mts: 'typescript',
    cts: 'typescript',
    tsx: 'tsx',
    js: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    jsx: 'jsx',
    json: 'json',
    md: 'markdown',
    mdx: 'markdown',
    yaml: 'yaml',
    yml: 'yaml',
    py: 'python',
    rb: 'ruby',
    go: 'go',
    rs: 'rust',
    java: 'java',
    swift: 'swift',
    cs: 'csharp',
    c: 'c',
    h: 'c',
    cc: 'cpp',
    cpp: 'cpp',
    hpp: 'cpp',
    php: 'php',
    sh: 'bash',
    bash: 'bash',
    zsh: 'bash',
    html: 'html',
    htm: 'html',
    css: 'css',
    scss: 'scss',
    sql: 'sql',
    xml: 'xml',
    toml: 'toml',
    ini: 'ini',
    env: 'bash',
    dockerfile: 'dockerfile',
  };

  return extMap[ext] ?? null;
};

// Helper to get shortened file path for display
export const shortenPath = (filePath: string | null | undefined): string => {
  if (!filePath) return 'Unknown file';
  const parts = filePath.split('/');
  if (parts.length <= 3) return filePath;
  return `.../${parts.slice(-3).join('/')}`;
};

// Helper to resolve tool ID from execution record
export const resolveToolId = (execution: ToolExecutionRecord): string => {
  const resolvedId =
    typeof execution.metadata?.resolvedToolId === 'string'
      ? execution.metadata.resolvedToolId.trim()
      : '';
  const rawName = typeof execution.toolName === 'string' ? execution.toolName.trim() : '';
  return resolvedId || rawName;
};
