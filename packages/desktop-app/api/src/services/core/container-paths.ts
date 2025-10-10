import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { PathManager } from '@aglit-ai/types';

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
