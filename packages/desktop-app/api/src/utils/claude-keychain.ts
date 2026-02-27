import { execFileSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const DEFAULT_OAUTH_SUFFIXES = ['', '-local-oauth', '-custom-oauth'];
const CLAUDE_CODE_SERVICE_PREFIX = 'Claude Code';
const CREDENTIAL_SUFFIX = '-credentials';
const CREDENTIAL_EXPIRY_SKEW_MS = 30 * 1000;
const HASHED_SERVICE_NAME_REGEX = /-credentials-[A-Fa-f0-9]{8}$/;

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

const getConfigHashSuffixCandidates = (configDir?: string): string[] => {
  const normalizedConfigDir = normalizeClaudeConfigDir(configDir);
  const variants = new Set<string>([normalizedConfigDir]);

  try {
    if (fs.existsSync(normalizedConfigDir)) {
      variants.add(fs.realpathSync.native(normalizedConfigDir).normalize('NFC'));
    }
  } catch {
    // Ignore realpath lookup failures and continue with the normalized candidate.
  }

  const suffixes = Array.from(variants).map(value => buildConfigHashSuffix(value));
  return Array.from(new Set(suffixes));
};

export const getClaudeCredentialServiceCandidates = (configDir?: string): string[] => {
  const hashSuffixes = getConfigHashSuffixCandidates(configDir);
  const suffixes = getOauthSuffixCandidates();
  const names: string[] = [];

  for (const oauthSuffix of suffixes) {
    for (const hashSuffix of hashSuffixes) {
      names.push(`${CLAUDE_CODE_SERVICE_PREFIX}${oauthSuffix}${CREDENTIAL_SUFFIX}${hashSuffix}`);
    }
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

type ClaudeCredentialMetadata = {
  hasToken: boolean;
  expiresAtMs: number | null;
  isExpired: boolean | null;
};

const normalizeCredentialExpiry = (raw: unknown): number | null => {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw >= 1_000_000_000_000 ? raw : raw * 1000;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return null;
    }
    if (/^\d+$/.test(trimmed)) {
      return normalizeCredentialExpiry(Number(trimmed));
    }
    const parsedDate = Date.parse(trimmed);
    if (Number.isFinite(parsedDate)) {
      return parsedDate;
    }
  }
  return null;
};

const hasCredentialToken = (payload: unknown): boolean => {
  if (!payload || typeof payload !== 'object') {
    return false;
  }
  const candidate = payload as Record<string, unknown>;
  const tokenFields = [
    candidate.accessToken,
    candidate.access_token,
    candidate.refreshToken,
    candidate.refresh_token,
    candidate.id_token,
    candidate.idToken,
    candidate.token,
  ];
  return tokenFields.some(value => typeof value === 'string' && value.trim().length > 0);
};

const getCredentialMetadata = (content: string): ClaudeCredentialMetadata => {
  try {
    const parsed = JSON.parse(content);
    if (!parsed || typeof parsed !== 'object') {
      return { hasToken: false, expiresAtMs: null, isExpired: null };
    }

    const parsedObj = parsed as Record<string, unknown>;
    const candidatePayloads: Array<Record<string, unknown>> = [];
    for (const candidate of [parsedObj.claudeAiOauth, parsedObj.oauth, parsedObj.auth, parsedObj]) {
      if (candidate && typeof candidate === 'object') {
        candidatePayloads.push(candidate as Record<string, unknown>);
      }
    }

    let credentialPayload: Record<string, unknown> | null = null;
    for (const candidate of candidatePayloads) {
      if (hasCredentialToken(candidate)) {
        credentialPayload = candidate;
        break;
      }
    }

    if (!credentialPayload) {
      return { hasToken: false, expiresAtMs: null, isExpired: null };
    }

    const rawExpiry =
      credentialPayload.expiresAt ??
      credentialPayload.expires_at ??
      parsedObj.expiresAt ??
      parsedObj.expires_at;
    const expiresAtMs = normalizeCredentialExpiry(rawExpiry);
    const isExpired =
      expiresAtMs === null ? null : expiresAtMs <= Date.now() + CREDENTIAL_EXPIRY_SKEW_MS;

    return {
      hasToken: true,
      expiresAtMs,
      isExpired,
    };
  } catch {
    return { hasToken: false, expiresAtMs: null, isExpired: null };
  }
};

const parseSecurityListQuotedPaths = (rawOutput: string): string[] => {
  const quoted = rawOutput.match(/"[^"]+"/g) ?? [];
  if (quoted.length > 0) {
    return quoted.map(value => value.slice(1, -1)).filter(Boolean);
  }

  return rawOutput
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => line.replace(/^"(.*)"$/, '$1'));
};

const getKeychainSearchList = (): string[] => {
  const commands: Array<string[]> = [['list-keychains', '-d', 'user'], ['list-keychains']];

  for (const args of commands) {
    try {
      const output = execFileSync('security', args, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const parsed = parseSecurityListQuotedPaths(output);
      if (parsed.length > 0) {
        return parsed;
      }
    } catch {
      // Try the next command variant.
    }
  }

  return [];
};

const readKeychainCredential = (serviceName: string, username: string): string | null => {
  const tryRead = (args: string[]): string | null => {
    try {
      const credentialsJson = execFileSync('security', args, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      return credentialsJson || null;
    } catch {
      return null;
    }
  };

  const userScoped = tryRead(['find-generic-password', '-s', serviceName, '-a', username, '-w']);
  if (userScoped) {
    return userScoped;
  }

  // Some Claude installs store the same service under a non-username account label.
  // Fall back to service-only lookup so we can still recover credentials.
  return tryRead(['find-generic-password', '-s', serviceName, '-w']);
};

const isHashedServiceName = (serviceName: string): boolean =>
  HASHED_SERVICE_NAME_REGEX.test(serviceName);

const scoreCredentialMetadata = (metadata: ClaudeCredentialMetadata): number => {
  let score = 0;
  if (metadata.hasToken) {
    score += 100;
  }
  if (metadata.isExpired === false) {
    score += 10;
  } else if (metadata.isExpired === null) {
    score += 1;
  }
  return score;
};

export const findClaudeCredentialsInKeychain = (options?: {
  username?: string;
  configDir?: string;
}): ClaudeKeychainMatch | null => {
  if (process.platform !== 'darwin') {
    return null;
  }

  const username = options?.username ?? os.userInfo().username;
  const primaryCandidates = getClaudeCredentialServiceCandidates(options?.configDir);
  const attempted = new Set<string>();
  const matches: Array<{
    serviceName: string;
    credentialsJson: string;
    metadata: ClaudeCredentialMetadata;
    isPrimary: boolean;
    order: number;
    isHashedService: boolean;
  }> = [];

  const inspectCandidate = (serviceName: string, isPrimary: boolean, order: number) => {
    if (!serviceName || attempted.has(serviceName)) {
      return;
    }
    attempted.add(serviceName);
    const credentialsJson = readKeychainCredential(serviceName, username);
    if (!credentialsJson) {
      return;
    }
    matches.push({
      serviceName,
      credentialsJson,
      metadata: getCredentialMetadata(credentialsJson),
      isPrimary,
      order,
      isHashedService: isHashedServiceName(serviceName),
    });
  };

  primaryCandidates.forEach((serviceName, index) => inspectCandidate(serviceName, true, index));
  const discoveredHashedServices = listClaudeCredentialHashedServiceNames();
  discoveredHashedServices.forEach((serviceName, index) =>
    inspectCandidate(serviceName, false, primaryCandidates.length + index)
  );

  if (matches.length === 0) {
    return null;
  }

  const bestMatch = [...matches].sort((a, b) => {
    const scoreDelta = scoreCredentialMetadata(b.metadata) - scoreCredentialMetadata(a.metadata);
    if (scoreDelta !== 0) {
      return scoreDelta;
    }
    const expiryDelta = (b.metadata.expiresAtMs ?? -1) - (a.metadata.expiresAtMs ?? -1);
    if (expiryDelta !== 0) {
      return expiryDelta;
    }
    if (a.isHashedService !== b.isHashedService) {
      return a.isHashedService ? 1 : -1;
    }
    if (a.isPrimary !== b.isPrimary) {
      return a.isPrimary ? -1 : 1;
    }
    return a.order - b.order;
  })[0];

  return {
    serviceName: bestMatch.serviceName,
    credentialsJson: bestMatch.credentialsJson,
  };
};

export const listClaudeCredentialHashedServiceNames = (): string[] => {
  if (process.platform !== 'darwin') {
    return [];
  }

  try {
    const keychainSearchList = getKeychainSearchList();
    const dumpArgs =
      keychainSearchList.length > 0 ? ['dump-keychain', ...keychainSearchList] : ['dump-keychain'];
    const output = execFileSync('security', dumpArgs, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 10 * 1024 * 1024,
    });
    const matches = output.match(/"Claude Code[^"]*-credentials-[A-Fa-f0-9]{8}"/g) ?? [];
    return Array.from(new Set(matches.map(match => match.replace(/"/g, ''))));
  } catch {
    return [];
  }
};
