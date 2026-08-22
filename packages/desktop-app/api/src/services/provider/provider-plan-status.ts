import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { AglitRouteTarget } from '@aglit-ai/types';

import type { ProviderPlanInfo } from './adapters/base-adapter';
import { PathManager } from '../../utils/path-manager';

const FREE_PLAN_INFO: ProviderPlanInfo = {
  isPaidPlan: false,
  planLabel: 'free',
  priority: 0,
  source: null,
};

const UNKNOWN_PLAN_INFO: ProviderPlanInfo = {
  isPaidPlan: false,
  planLabel: null,
  priority: 0,
  source: null,
};

const MAX_PLAN_PRIORITY = 400;
const ENTERPRISE_PLAN_PRIORITY = 350;
const TEAM_PLAN_PRIORITY = 300;
const PRO_PLAN_PRIORITY = 250;
const PAID_PLAN_PRIORITY = 200;
const API_KEY_PLAN_PRIORITY = 180;

const PLAN_HINTS: Array<{ pattern: RegExp; priority: number; label: string; paid: boolean }> = [
  { pattern: /\bmax\b/i, priority: MAX_PLAN_PRIORITY, label: 'max', paid: true },
  {
    pattern: /\benterprise\b|\bbusiness\b/i,
    priority: ENTERPRISE_PLAN_PRIORITY,
    label: 'enterprise',
    paid: true,
  },
  { pattern: /\bteam\b/i, priority: TEAM_PLAN_PRIORITY, label: 'team', paid: true },
  {
    pattern: /\bpro\b|\bplus\b|\bpremium\b/i,
    priority: PRO_PLAN_PRIORITY,
    label: 'pro',
    paid: true,
  },
  {
    pattern: /\bpaid\b|\bindividual\b|\bsubscription\b/i,
    priority: PAID_PLAN_PRIORITY,
    label: 'paid',
    paid: true,
  },
  { pattern: /\bfree\b/i, priority: 0, label: 'free', paid: false },
];

const resolvePlanInfoFromValue = (
  provider: AglitRouteTarget,
  rawValue: unknown,
  source: string
): ProviderPlanInfo | null => {
  if (typeof rawValue !== 'string') {
    return null;
  }
  const normalized = rawValue.trim();
  if (!normalized) {
    return null;
  }
  for (const hint of PLAN_HINTS) {
    if (hint.pattern.test(normalized)) {
      return {
        isPaidPlan: hint.paid,
        planLabel: hint.label,
        priority: hint.priority,
        source: `${provider}:${source}`,
      };
    }
  }
  return null;
};

const chooseHigherPriorityPlan = (
  current: ProviderPlanInfo | null,
  candidate: ProviderPlanInfo | null
): ProviderPlanInfo | null => {
  if (!candidate) {
    return current;
  }
  if (!current || candidate.priority > current.priority) {
    return candidate;
  }
  return current;
};

const readJsonFile = (filePath: string): unknown | null => {
  try {
    if (!fs.existsSync(filePath)) {
      return null;
    }
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
};

const decodeJwtPayload = (token: string): unknown | null => {
  if (typeof token !== 'string' || token.trim().length === 0) {
    return null;
  }
  const parts = token.split('.');
  if (parts.length < 2 || !parts[1]) {
    return null;
  }

  try {
    const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=');
    const payload = Buffer.from(padded, 'base64').toString('utf8');
    return JSON.parse(payload);
  } catch {
    return null;
  }
};

const findPlanInfoInObject = (
  provider: AglitRouteTarget,
  value: unknown,
  source: string,
  depth: number = 0
): ProviderPlanInfo | null => {
  if (depth > 4 || value == null) {
    return null;
  }
  if (typeof value === 'string') {
    return resolvePlanInfoFromValue(provider, value, source);
  }
  if (Array.isArray(value)) {
    let best: ProviderPlanInfo | null = null;
    for (const entry of value) {
      best = chooseHigherPriorityPlan(
        best,
        findPlanInfoInObject(provider, entry, source, depth + 1)
      );
    }
    return best;
  }
  if (typeof value !== 'object') {
    return null;
  }

  let best: ProviderPlanInfo | null = null;
  for (const [key, nestedValue] of Object.entries(value)) {
    if (/token|secret|cookie|authorization|access|refresh/i.test(key)) {
      continue;
    }
    const keyPlanInfo =
      /plan|subscription|tier|rate/i.test(key) && typeof nestedValue === 'string'
        ? resolvePlanInfoFromValue(provider, nestedValue, `${source}.${key}`)
        : null;
    best = chooseHigherPriorityPlan(best, keyPlanInfo);
    best = chooseHigherPriorityPlan(
      best,
      findPlanInfoInObject(provider, nestedValue, `${source}.${key}`, depth + 1)
    );
  }
  return best;
};

const apiKeyPlanInfo = (
  provider: AglitRouteTarget,
  envVarNames: string[]
): ProviderPlanInfo | null => {
  for (const envVarName of envVarNames) {
    const value = process.env[envVarName];
    if (typeof value === 'string' && value.trim().length > 0) {
      return {
        isPaidPlan: true,
        planLabel: 'api-key',
        priority: API_KEY_PLAN_PRIORITY,
        source: `${provider}:env:${envVarName}`,
      };
    }
  }
  return null;
};

const resolveClaudePlanInfo = (): ProviderPlanInfo => {
  const apiKeyPlan = apiKeyPlanInfo('claude', ['ANTHROPIC_API_KEY']);
  if (apiKeyPlan) {
    return apiKeyPlan;
  }

  const candidates = Array.from(
    new Set([
      path.join(PathManager.getClaudeConfigDir(), '.credentials.json'),
      path.join(os.homedir(), '.claude', '.credentials.json'),
    ])
  );

  let best: ProviderPlanInfo | null = null;
  for (const candidatePath of candidates) {
    const parsed = readJsonFile(candidatePath);
    if (!parsed || typeof parsed !== 'object') {
      continue;
    }
    const record = parsed as Record<string, unknown>;
    best = chooseHigherPriorityPlan(
      best,
      findPlanInfoInObject('claude', record.claudeAiOauth, candidatePath)
    );
    best = chooseHigherPriorityPlan(best, findPlanInfoInObject('claude', record, candidatePath));
  }

  return best ?? UNKNOWN_PLAN_INFO;
};

const resolveCodexPlanInfo = (): ProviderPlanInfo => {
  const apiKeyPlan = apiKeyPlanInfo('codex', ['OPENAI_API_KEY']);
  if (apiKeyPlan) {
    return apiKeyPlan;
  }

  const candidates = Array.from(
    new Set([
      path.join(PathManager.getCodexConfigDir(), 'auth.json'),
      path.join(os.homedir(), '.codex', 'auth.json'),
    ])
  );

  let best: ProviderPlanInfo | null = null;
  for (const candidatePath of candidates) {
    const parsed = readJsonFile(candidatePath);
    best = chooseHigherPriorityPlan(best, findPlanInfoInObject('codex', parsed, candidatePath));
    if (!parsed || typeof parsed !== 'object') {
      continue;
    }
    const record = parsed as Record<string, unknown>;
    const tokens =
      record.tokens && typeof record.tokens === 'object' && !Array.isArray(record.tokens)
        ? (record.tokens as Record<string, unknown>)
        : null;
    if (!tokens) {
      continue;
    }
    const idTokenPayload =
      typeof tokens.id_token === 'string' ? decodeJwtPayload(tokens.id_token) : null;
    const accessTokenPayload =
      typeof tokens.access_token === 'string' ? decodeJwtPayload(tokens.access_token) : null;
    best = chooseHigherPriorityPlan(
      best,
      findPlanInfoInObject('codex', idTokenPayload, `${candidatePath}.tokens.id_token`)
    );
    best = chooseHigherPriorityPlan(
      best,
      findPlanInfoInObject('codex', accessTokenPayload, `${candidatePath}.tokens.access_token`)
    );
  }

  return best ?? UNKNOWN_PLAN_INFO;
};

const resolveGeminiPlanInfo = (): ProviderPlanInfo => {
  const apiKeyPlan = apiKeyPlanInfo('gemini', ['GEMINI_API_KEY', 'GOOGLE_API_KEY']);
  if (apiKeyPlan) {
    return apiKeyPlan;
  }

  const candidates = Array.from(
    new Set([
      path.join(PathManager.getGeminiConfigDir(), 'settings.json'),
      path.join(PathManager.getGeminiConfigDir(), 'state.json'),
      path.join(PathManager.getGeminiConfigDir(), 'google_accounts.json'),
      path.join(os.homedir(), '.gemini', 'settings.json'),
      path.join(os.homedir(), '.gemini', 'state.json'),
      path.join(os.homedir(), '.gemini', 'google_accounts.json'),
    ])
  );

  let best: ProviderPlanInfo | null = null;
  for (const candidatePath of candidates) {
    best = chooseHigherPriorityPlan(
      best,
      findPlanInfoInObject('gemini', readJsonFile(candidatePath), candidatePath)
    );
  }

  return best ?? FREE_PLAN_INFO;
};

const resolveCopilotPlanInfo = (): ProviderPlanInfo => {
  const candidates = Array.from(
    new Set([
      path.join(PathManager.getCopilotConfigDir(), 'config.json'),
      path.join(PathManager.getCopilotConfigDir(), 'hosts.json'),
      path.join(PathManager.getCopilotConfigDir(), 'apps.json'),
      path.join(os.homedir(), '.config', 'github-copilot', 'config.json'),
      path.join(os.homedir(), '.config', 'github-copilot', 'hosts.json'),
      path.join(os.homedir(), '.config', 'github-copilot', 'apps.json'),
    ])
  );

  let best: ProviderPlanInfo | null = null;
  for (const candidatePath of candidates) {
    best = chooseHigherPriorityPlan(
      best,
      findPlanInfoInObject('copilot', readJsonFile(candidatePath), candidatePath)
    );
  }

  return best ?? FREE_PLAN_INFO;
};

export const resolveProviderPlanInfo = (provider: AglitRouteTarget): ProviderPlanInfo => {
  switch (provider) {
    case 'claude':
      return resolveClaudePlanInfo();
    case 'codex':
      return resolveCodexPlanInfo();
    case 'gemini':
      return resolveGeminiPlanInfo();
    case 'copilot':
      return resolveCopilotPlanInfo();
    case 'grok':
      return (
        apiKeyPlanInfo('grok', ['XAI_API_KEY', 'GROK_CODE_XAI_API_KEY']) ?? {
          isPaidPlan: true,
          planLabel: 'grok.com',
          priority: 40,
          source: 'grok:auth.json',
        }
      );
    case 'qwen':
      return FREE_PLAN_INFO;
    case 'ollama':
      return FREE_PLAN_INFO;
    default:
      return UNKNOWN_PLAN_INFO;
  }
};
