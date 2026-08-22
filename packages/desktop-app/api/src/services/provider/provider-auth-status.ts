import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { findClaudeCredentialsInKeychain } from '../../utils/claude-keychain';
import { PathManager } from '../../utils/path-manager';

type LoggedInStatus = {
  loggedIn: boolean;
  evidencePaths: string[];
};

export type CliStatusSnapshot = {
  codex: LoggedInStatus;
  claude: LoggedInStatus;
  gemini: LoggedInStatus;
  qwen: LoggedInStatus;
  grok: LoggedInStatus;
  copilot: LoggedInStatus;
};

const CLI_STATUS_CACHE_TTL_MS = 2000;
let cliStatusCache: { timestamp: number; snapshot: CliStatusSnapshot } | null = null;

const readFileForKeywords = (filePath: string, keywords: string[]): boolean => {
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    const lower = content.toLowerCase();
    return keywords.some(keyword => lower.includes(keyword.toLowerCase()));
  } catch {
    return false;
  }
};

const collectFilesWithKeywords = (
  rootPath: string,
  keywords: string[],
  fileNamePattern: RegExp,
  maxDepth: number = 3
): string[] => {
  if (!fs.existsSync(rootPath)) {
    return [];
  }

  const matches: string[] = [];
  const stack: Array<{ dir: string; depth: number }> = [];

  const initialStat = fs.statSync(rootPath);
  if (initialStat.isFile()) {
    return fileNamePattern.test(path.basename(rootPath)) && readFileForKeywords(rootPath, keywords)
      ? [rootPath]
      : [];
  }

  stack.push({ dir: rootPath, depth: 0 });
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) {
      continue;
    }

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const fullPath = path.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (current.depth < maxDepth) {
          stack.push({ dir: fullPath, depth: current.depth + 1 });
        }
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      if (fileNamePattern.test(entry.name) && readFileForKeywords(fullPath, keywords)) {
        matches.push(fullPath);
      }
    }
  }

  return matches;
};

const determineCodexLoginStatus = (): LoggedInStatus => {
  const homeDir = os.homedir();
  const codexHomeDir = PathManager.getCodexHomeDir();
  const codexConfigDir = PathManager.getCodexConfigDir();
  const codexXdgConfigDir = PathManager.getCodexXdgConfigDir();
  const platformCodexStateDirs: string[] = [];
  if (process.platform === 'darwin') {
    platformCodexStateDirs.push(path.join(homeDir, 'Library', 'Application Support', 'codex'));
  } else if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    platformCodexStateDirs.push(path.join(appData, 'codex'));
  } else if (process.platform === 'linux') {
    platformCodexStateDirs.push(path.join(homeDir, '.local', 'share', 'codex'));
  }

  const keywords = [
    'refresh_token',
    'access_token',
    'session_token',
    'id_token',
    'auth_method',
    'auth_mode',
    'authmode',
    'chatgpt',
    'openai_api_key',
    'openaiapikey',
  ];
  const pattern = /(auth|token|session|config)\.(json|toml)$/i;
  const candidates = Array.from(
    new Set([
      path.join(codexHomeDir, '.codex'),
      path.join(codexHomeDir, '.codex', 'auth'),
      path.join(codexHomeDir, '.codex', 'config.toml'),
      path.join(codexHomeDir, '.config', 'codex'),
      codexConfigDir,
      codexXdgConfigDir,
      path.join(homeDir, '.codex'),
      path.join(homeDir, '.codex', 'auth'),
      path.join(homeDir, '.codex', 'config.toml'),
      path.join(homeDir, '.config', 'codex'),
      ...platformCodexStateDirs,
    ])
  );

  const matches = new Set<string>();
  const explicitAuthFiles = Array.from(
    new Set([
      path.join(codexConfigDir, 'auth.json'),
      path.join(codexHomeDir, '.codex', 'auth.json'),
      path.join(codexXdgConfigDir, 'auth.json'),
      path.join(homeDir, '.codex', 'auth.json'),
      path.join(homeDir, '.config', 'codex', 'auth.json'),
      ...platformCodexStateDirs.map(dir => path.join(dir, 'auth.json')),
    ])
  );

  const hasCodexAuthData = (candidatePath: string): boolean => {
    try {
      const raw = fs.readFileSync(candidatePath, 'utf8');
      if (!raw || raw.trim().length === 0) {
        return false;
      }
      const parsed = JSON.parse(raw);
      const nestedTokens = parsed?.tokens;
      const parsedAuth = parsed?.auth;
      const tokenLike =
        parsed?.refresh_token ||
        parsed?.access_token ||
        parsed?.session_token ||
        parsed?.refreshToken ||
        parsed?.accessToken ||
        parsed?.sessionToken ||
        parsed?.id_token ||
        parsed?.idToken ||
        nestedTokens?.refresh_token ||
        nestedTokens?.access_token ||
        nestedTokens?.id_token ||
        nestedTokens?.refreshToken ||
        nestedTokens?.accessToken ||
        nestedTokens?.idToken ||
        parsedAuth?.refresh_token ||
        parsedAuth?.access_token ||
        parsedAuth?.id_token ||
        parsedAuth?.refreshToken ||
        parsedAuth?.accessToken ||
        parsedAuth?.idToken;
      const authMode =
        (typeof parsed?.auth_mode === 'string' && parsed.auth_mode.trim().length > 0) ||
        (typeof parsed?.authMode === 'string' && parsed.authMode.trim().length > 0) ||
        (typeof parsed?.auth_method === 'string' && parsed.auth_method.trim().length > 0);
      const apiKey =
        (typeof parsed?.OPENAI_API_KEY === 'string' && parsed.OPENAI_API_KEY.trim().length > 0) ||
        (typeof parsed?.openai_api_key === 'string' && parsed.openai_api_key.trim().length > 0) ||
        (typeof parsed?.openaiApiKey === 'string' && parsed.openaiApiKey.trim().length > 0);
      return Boolean(tokenLike || authMode || apiKey);
    } catch {
      try {
        const fallbackRaw = fs.readFileSync(candidatePath, 'utf8');
        return /refresh_token|access_token|session_token|id_token|auth[_-]?mode|auth[_-]?method|openai[_-]?api[_-]?key|chatgpt/i.test(
          fallbackRaw
        );
      } catch {
        return false;
      }
    }
  };

  for (const authFile of explicitAuthFiles) {
    if (fs.existsSync(authFile) && hasCodexAuthData(authFile)) {
      matches.add(authFile);
    }
  }
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) {
      continue;
    }
    collectFilesWithKeywords(candidate, keywords, pattern).forEach(filePath =>
      matches.add(filePath)
    );
  }

  return {
    loggedIn: matches.size > 0,
    evidencePaths: Array.from(matches),
  };
};

const determineClaudeCodeLoginStatus = (): LoggedInStatus => {
  const homeDir = os.homedir();
  const evidencePaths: string[] = [];
  const claudeConfigDir = PathManager.getClaudeConfigDir();

  if (process.env.ANTHROPIC_API_KEY) {
    return {
      loggedIn: true,
      evidencePaths: ['Environment variable: ANTHROPIC_API_KEY'],
    };
  }

  const hasClaudeOauthPayload = (payload: unknown): boolean => {
    if (!payload || typeof payload !== 'object') {
      return false;
    }
    const record = payload as Record<string, unknown>;
    return Boolean(
      record.accessToken ||
      record.refreshToken ||
      record.access_token ||
      record.refresh_token ||
      record.id_token ||
      record.idToken
    );
  };

  const hasClaudeAuthData = (candidatePath: string): boolean => {
    try {
      const config = JSON.parse(fs.readFileSync(candidatePath, 'utf8'));
      return Boolean(
        hasClaudeOauthPayload(config?.claudeAiOauth) ||
        hasClaudeOauthPayload(config?.oauth) ||
        hasClaudeOauthPayload(config?.auth) ||
        hasClaudeOauthPayload(config)
      );
    } catch {
      return false;
    }
  };

  const candidates = [
    path.join(claudeConfigDir, '.credentials.json'),
    path.join(homeDir, '.claude', '.credentials.json'),
    path.join(claudeConfigDir, '.claude.json'),
    path.join(homeDir, '.claude.json'),
    path.join(homeDir, '.claude', '.claude.json'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && hasClaudeAuthData(candidate)) {
      evidencePaths.push(candidate);
    }
  }

  if (process.platform === 'darwin' && evidencePaths.length === 0) {
    try {
      const username = os.userInfo().username;
      const keychainMatch = findClaudeCredentialsInKeychain({
        username,
        configDir: claudeConfigDir,
      });
      if (keychainMatch?.credentialsJson) {
        evidencePaths.push(`macOS Keychain: ${keychainMatch.serviceName}`);
      }
    } catch {
      // Ignore keychain lookup failures here; they are best-effort.
    }
  }

  return {
    loggedIn: evidencePaths.length > 0,
    evidencePaths,
  };
};

const ensureGeminiSettings = (configDir: string): void => {
  try {
    const settingsPath = path.join(configDir, 'settings.json');
    let settings: Record<string, unknown> = {};
    if (fs.existsSync(settingsPath)) {
      settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    }
    const selectedType = (settings as any)?.security?.auth?.selectedType;
    if (!selectedType) {
      const nextSettings = {
        ...settings,
        security: {
          ...((settings as any).security ?? {}),
          auth: {
            ...((settings as any).security?.auth ?? {}),
            selectedType: 'oauth-personal',
          },
        },
      };
      fs.writeFileSync(settingsPath, JSON.stringify(nextSettings, null, 2));
    }
  } catch {
    // Ignore best-effort settings writes during auth checks.
  }
};

const determineGeminiLoginStatus = (): LoggedInStatus => {
  const evidencePaths: string[] = [];
  const geminiConfigDir = PathManager.getGeminiConfigDir();
  const oauthPath = path.join(geminiConfigDir, 'oauth_creds.json');

  if (fs.existsSync(oauthPath)) {
    try {
      const raw = fs.readFileSync(oauthPath, 'utf8');
      const parsed = raw ? JSON.parse(raw) : null;
      const tokenLike =
        parsed?.refresh_token || parsed?.access_token || parsed?.token || parsed?.id_token;
      if (tokenLike) {
        ensureGeminiSettings(geminiConfigDir);
        evidencePaths.push(`oauth_creds.json in ${geminiConfigDir}`);
      }
    } catch {
      // Ignore parse failures for auth detection.
    }
  }

  return {
    loggedIn: evidencePaths.length > 0,
    evidencePaths,
  };
};

const determineQwenLoginStatus = (): LoggedInStatus => {
  const authEvidencePaths: string[] = [];
  const runtimeHints: string[] = [];
  const qwenHomeDir = PathManager.getQwenHomeDir();
  const qwenConfigDir = PathManager.getQwenConfigDir();
  const homeDir = os.homedir();

  if (process.env.QWEN_API_KEY) {
    return {
      loggedIn: true,
      evidencePaths: ['Environment variable: QWEN_API_KEY'],
    };
  }

  try {
    runtimeHints.push(`CLI executable: ${PathManager.getQwenCliPath()}`);
  } catch {
    // Ignore missing CLI path hints.
  }

  const hasCredentialLikeData = (value: unknown, depth = 0): boolean => {
    if (depth > 4 || value == null) {
      return false;
    }
    if (typeof value === 'string') {
      return value.trim().length > 0;
    }
    if (Array.isArray(value)) {
      return value.some(entry => hasCredentialLikeData(entry, depth + 1));
    }
    if (typeof value !== 'object') {
      return false;
    }
    for (const [key, entryValue] of Object.entries(value)) {
      const normalizedKey = key.toLowerCase();
      const tokenLikeKey =
        normalizedKey.includes('token') ||
        normalizedKey.includes('api_key') ||
        normalizedKey.includes('apikey') ||
        normalizedKey.includes('access_key') ||
        normalizedKey.includes('refresh');
      if (!tokenLikeKey) {
        continue;
      }
      if (typeof entryValue === 'string' && entryValue.trim().length > 0) {
        return true;
      }
      if (typeof entryValue === 'object' && hasCredentialLikeData(entryValue, depth + 1)) {
        return true;
      }
    }
    return false;
  };

  const qwenConfigPaths = [
    path.join(qwenConfigDir, 'config.json'),
    path.join(qwenConfigDir, 'settings.json'),
    path.join(qwenHomeDir, '.qwen', 'config.json'),
    path.join(qwenHomeDir, '.qwen', 'settings.json'),
    path.join(qwenHomeDir, '.config', 'qwen', 'config.json'),
    path.join(homeDir, '.qwen', 'config.json'),
    path.join(homeDir, '.qwen', 'settings.json'),
    path.join(homeDir, '.config', 'qwen', 'config.json'),
    path.join(homeDir, '.config', 'qwen', 'settings.json'),
    path.join(homeDir, '.qwenrc'),
  ];

  for (const configPath of qwenConfigPaths) {
    try {
      if (!fs.existsSync(configPath)) {
        continue;
      }
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (
        hasCredentialLikeData((config as any).api_key) ||
        hasCredentialLikeData((config as any).token) ||
        hasCredentialLikeData((config as any).auth) ||
        hasCredentialLikeData((config as any).oauth) ||
        hasCredentialLikeData((config as any).credentials) ||
        hasCredentialLikeData((config as any).security?.auth)
      ) {
        authEvidencePaths.push(configPath);
      }
    } catch {
      // Ignore malformed config files while detecting auth.
    }
  }

  return {
    loggedIn: authEvidencePaths.length > 0,
    evidencePaths: authEvidencePaths.length > 0 ? authEvidencePaths : runtimeHints,
  };
};

const determineCopilotLoginStatus = (): LoggedInStatus => {
  const authEvidencePaths: string[] = [];
  const runtimeHints: string[] = [];
  const homeDir = os.homedir();
  const copilotConfigDir = PathManager.getCopilotConfigDir();
  const candidates = Array.from(
    new Set([
      copilotConfigDir,
      path.join(homeDir, '.copilot'),
      path.join(copilotConfigDir, 'config.json'),
      path.join(copilotConfigDir, 'session-state'),
      path.join(homeDir, '.copilot', 'config.json'),
      path.join(homeDir, '.copilot', 'session-state'),
    ])
  );

  if (process.env.COPILOT_GITHUB_TOKEN) {
    return {
      loggedIn: true,
      evidencePaths: ['Environment variable: COPILOT_GITHUB_TOKEN'],
    };
  }
  if (process.env.GH_TOKEN) {
    return {
      loggedIn: true,
      evidencePaths: ['Environment variable: GH_TOKEN'],
    };
  }
  if (process.env.GITHUB_TOKEN) {
    return {
      loggedIn: true,
      evidencePaths: ['Environment variable: GITHUB_TOKEN'],
    };
  }

  try {
    runtimeHints.push(`CLI executable: ${PathManager.getCopilotCliPath()}`);
  } catch {
    // Ignore missing CLI path hints.
  }

  const hasCopilotAuthData = (candidatePath: string): boolean => {
    try {
      const raw = fs.readFileSync(candidatePath, 'utf8');
      if (!raw || raw.trim().length === 0) {
        return false;
      }
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const lastLoggedInUser =
        typeof parsed.last_logged_in_user === 'string' && parsed.last_logged_in_user.trim();
      const loggedInUsers = parsed.logged_in_users;
      const tokenLike =
        typeof parsed.access_token === 'string' ||
        typeof parsed.refresh_token === 'string' ||
        typeof parsed.token === 'string' ||
        typeof parsed.oauth_token === 'string';
      const hasUsers =
        Array.isArray(loggedInUsers) ||
        (loggedInUsers &&
          typeof loggedInUsers === 'object' &&
          Object.keys(loggedInUsers).length > 0);
      return Boolean(lastLoggedInUser || hasUsers || tokenLike);
    } catch {
      try {
        const fallbackRaw = fs.readFileSync(candidatePath, 'utf8');
        return /logged_in_users|last_logged_in_user|access_token|refresh_token|oauth|copilot|github/i.test(
          fallbackRaw
        );
      } catch {
        return false;
      }
    }
  };

  const keywords = [
    'logged_in_users',
    'last_logged_in_user',
    'access_token',
    'refresh_token',
    'oauth',
    'copilot',
    'github',
    'credentials',
  ];
  const pattern = /(config|auth|token|session|settings)\.(json|jsonl)$/i;

  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) {
      continue;
    }
    if (fs.statSync(candidate).isFile() && hasCopilotAuthData(candidate)) {
      authEvidencePaths.push(candidate);
      continue;
    }
    collectFilesWithKeywords(candidate, keywords, pattern).forEach(filePath => {
      if (hasCopilotAuthData(filePath)) {
        authEvidencePaths.push(filePath);
      }
    });
  }

  return {
    loggedIn: authEvidencePaths.length > 0,
    evidencePaths:
      authEvidencePaths.length > 0 ? Array.from(new Set(authEvidencePaths)) : runtimeHints,
  };
};

const determineGrokLoginStatus = (): LoggedInStatus => {
  if (process.env.XAI_API_KEY?.trim() || process.env.GROK_CODE_XAI_API_KEY?.trim()) {
    return {
      loggedIn: true,
      evidencePaths: ['Environment variable: XAI_API_KEY'],
    };
  }

  const runtimeHints: string[] = [];
  try {
    runtimeHints.push(`CLI executable: ${PathManager.getGrokCliPath()}`);
  } catch {
    // Ignore missing CLI path hints.
  }

  const candidates = Array.from(
    new Set([
      path.join(PathManager.getGrokHomeDir(), 'auth.json'),
      path.join(os.homedir(), '.grok', 'auth.json'),
    ])
  );

  const authEvidencePaths: string[] = [];
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) {
      continue;
    }
    try {
      const raw = fs.readFileSync(candidate, 'utf8');
      if (!raw || raw.trim().length === 0) {
        continue;
      }
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && Object.keys(parsed as object).length > 0) {
        authEvidencePaths.push(candidate);
      }
    } catch {
      // Ignore unreadable auth files.
    }
  }

  return {
    loggedIn: authEvidencePaths.length > 0,
    evidencePaths: authEvidencePaths.length > 0 ? authEvidencePaths : runtimeHints,
  };
};

export const getProviderCliStatusSnapshot = async (): Promise<CliStatusSnapshot> => {
  if (cliStatusCache && Date.now() - cliStatusCache.timestamp < CLI_STATUS_CACHE_TTL_MS) {
    return cliStatusCache.snapshot;
  }

  const snapshot: CliStatusSnapshot = {
    codex: determineCodexLoginStatus(),
    claude: determineClaudeCodeLoginStatus(),
    gemini: determineGeminiLoginStatus(),
    qwen: determineQwenLoginStatus(),
    grok: determineGrokLoginStatus(),
    copilot: determineCopilotLoginStatus(),
  };

  cliStatusCache = {
    timestamp: Date.now(),
    snapshot,
  };
  return snapshot;
};
