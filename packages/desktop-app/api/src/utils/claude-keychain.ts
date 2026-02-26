import { execFileSync } from 'child_process';
import * as crypto from 'crypto';
import * as os from 'os';
import * as path from 'path';

const DEFAULT_OAUTH_SUFFIXES = ['', '-local-oauth', '-custom-oauth'];
const CLAUDE_CODE_SERVICE_PREFIX = 'Claude Code';
const CREDENTIAL_SUFFIX = '-credentials';

const normalizeOauthSuffix = (value: string): string => {
  const trimmed = value.trim();
  if (!trimmed) {
    return '';
  }
  return trimmed.startsWith('-') ? trimmed : `-${trimmed}`;
};

const getOauthSuffixCandidates = (): string[] => {
  const candidates: string[] = [];
  const explicitSuffix = normalizeOauthSuffix(process.env.AGLIT_CLAUDE_OAUTH_FILE_SUFFIX ?? '');
  if (explicitSuffix) {
    candidates.push(explicitSuffix);
  }
  if (process.env.CLAUDE_CODE_CUSTOM_OAUTH_URL) {
    candidates.push('-custom-oauth');
  }
  candidates.push(...DEFAULT_OAUTH_SUFFIXES);
  return Array.from(new Set(candidates));
};

const normalizeClaudeConfigDir = (configDir?: string): string => {
  const trimmed = typeof configDir === 'string' ? configDir.trim() : '';
  const resolved = trimmed.length > 0 ? trimmed : path.join(os.homedir(), '.claude');
  return resolved.normalize('NFC');
};

const buildConfigHashSuffix = (configDir: string): string => {
  const hash = crypto.createHash('sha256').update(configDir).digest('hex').slice(0, 8);
  return `-${hash}`;
};

export const getClaudeCredentialServiceCandidates = (configDir?: string): string[] => {
  const normalizedConfigDir = normalizeClaudeConfigDir(configDir);
  const hashedSuffix = buildConfigHashSuffix(normalizedConfigDir);
  const suffixes = getOauthSuffixCandidates();
  const names: string[] = [];

  for (const oauthSuffix of suffixes) {
    names.push(`${CLAUDE_CODE_SERVICE_PREFIX}${oauthSuffix}${CREDENTIAL_SUFFIX}${hashedSuffix}`);
  }
  for (const oauthSuffix of suffixes) {
    names.push(`${CLAUDE_CODE_SERVICE_PREFIX}${oauthSuffix}${CREDENTIAL_SUFFIX}`);
  }

  return Array.from(new Set(names));
};

export type ClaudeKeychainMatch = {
  serviceName: string;
  credentialsJson: string;
};

export const findClaudeCredentialsInKeychain = (options?: {
  username?: string;
  configDir?: string;
}): ClaudeKeychainMatch | null => {
  if (process.platform !== 'darwin') {
    return null;
  }

  const username = options?.username ?? os.userInfo().username;
  const candidates = getClaudeCredentialServiceCandidates(options?.configDir);

  for (const serviceName of candidates) {
    try {
      const credentialsJson = execFileSync(
        'security',
        ['find-generic-password', '-s', serviceName, '-a', username, '-w'],
        {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }
      ).trim();
      if (credentialsJson) {
        return { serviceName, credentialsJson };
      }
    } catch {
      // Try next candidate.
    }
  }

  return null;
};

export const listClaudeCredentialHashedServiceNames = (): string[] => {
  if (process.platform !== 'darwin') {
    return [];
  }

  try {
    const output = execFileSync('security', ['dump-keychain'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 10 * 1024 * 1024,
    });
    const matches = output.match(/"Claude Code[^"]*-credentials-[a-f0-9]{8}"/g) ?? [];
    return Array.from(new Set(matches.map(match => match.replace(/"/g, ''))));
  } catch {
    return [];
  }
};
