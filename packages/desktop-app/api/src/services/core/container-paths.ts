import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { PathManager } from '../../utils/path-manager';

export const CONTAINER_USERNAME = 'aglit';
export const CONTAINER_HOME_DIR = '/home/aglit';
export const CONTAINER_SESSION_ROOT = path.posix.join(CONTAINER_HOME_DIR, '.aglit-ai', 'sessions');
export const CONTAINER_SANDBOX_BIN_DIR = path.posix.join(
  CONTAINER_HOME_DIR,
  '.aglit-sandbox',
  'bin'
);
export const CONTAINER_CLAUDE_USER = 'claudecli';
export const CONTAINER_CLAUDE_USER_HOME_DIR = path.posix.join('/home', CONTAINER_CLAUDE_USER);
export const CONTAINER_CLAUDE_HOME_DIR = path.posix.join(CONTAINER_CLAUDE_USER_HOME_DIR, '.claude');
export const CONTAINER_CLAUDE_CONFIG_PATH = path.posix.join(
  CONTAINER_CLAUDE_USER_HOME_DIR,
  '.claude.json'
);
export const CONTAINER_CLAUDE_CONFIG_DIR = path.posix.join(
  CONTAINER_CLAUDE_USER_HOME_DIR,
  '.config',
  'claude'
);
export const CONTAINER_ANTHROPIC_DIR = path.posix.join(
  CONTAINER_CLAUDE_USER_HOME_DIR,
  '.anthropic'
);
export const CONTAINER_CODEX_USER = 'codexcli';
export const CONTAINER_CODEX_USER_HOME_DIR = path.posix.join('/home', CONTAINER_CODEX_USER);
export const CONTAINER_CODEX_HOME_DIR = path.posix.join(CONTAINER_CODEX_USER_HOME_DIR, '.codex');
export const CONTAINER_CONFIG_ROOT_DIR = path.posix.join(CONTAINER_HOME_DIR, '.config');
export const CONTAINER_CODEX_CONFIG_DIR = path.posix.join(
  CONTAINER_CODEX_USER_HOME_DIR,
  '.config',
  'codex'
);

export interface SharedCliPaths {
  homeDir: string;
  codexCliPath: string;
  codexCliDir: string;
  codexVendorDir: string | null;
  codexHomeDir: string;
  codexConfigDir: string;
  claudeCliPath: string;
  claudeCliDir: string;
  claudeConfigPath: string;
  anthropicDir: string;
  userDataDir: string;
}

export function resolveSharedCliPaths(): SharedCliPaths {
  const homeDir = os.homedir();

  const claudeCliPath = PathManager.getClaudeCliPath();
  const codexCliPath = PathManager.getCodexCliPath();

  const claudeCliDir = path.dirname(claudeCliPath);
  const codexCliDir = path.dirname(codexCliPath);

  const codexVendorCandidate = path.resolve(codexCliDir, '..', 'vendor');
  const codexVendorDir = fs.existsSync(codexVendorCandidate) ? codexVendorCandidate : null;

  const codexHomeDir = path.join(homeDir, '.codex');
  const codexConfigDir = path.join(homeDir, '.config', 'codex');
  const claudeConfigPath = path.join(homeDir, '.claude.json');
  const anthropicDir = path.join(homeDir, '.anthropic');
  const userDataDir = PathManager.getUserDataPath();

  try {
    fs.mkdirSync(codexHomeDir, { recursive: true });
  } catch {
    // ignore
  }

  return {
    homeDir,
    codexCliPath,
    codexCliDir,
    codexVendorDir,
    codexHomeDir,
    codexConfigDir,
    claudeCliPath,
    claudeCliDir,
    claudeConfigPath,
    anthropicDir,
    userDataDir,
  };
}
