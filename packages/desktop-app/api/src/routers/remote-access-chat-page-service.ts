import { CookieOptions, Response } from 'express';
import { container } from 'tsyringe';
import { REMOTE_ACCESS_PREFIXES, type AgentConfig, type Provider } from '@aglit-ai/types';
import { AgentManagementService } from '../services/agent/agent-management-service.js';
import {
  RemoteAccessService,
  PUBLIC_CHAT_SESSION_COOKIE,
  PUBLIC_CHAT_SESSION_TTL_MS,
} from '../services/remote/remote-access-service.js';
import {
  REMOTE_SESSION_COOKIE,
  REMOTE_SESSION_COOKIE_MAX_AGE_MS,
} from '../services/remote/remote-session-service.js';
import type {
  ChatStreamPreferences,
  RemoteAccessChatConfig,
} from '../services/remote/remote-access-service.js';
import { resolveDesktopIndexHtmlPath } from '../utils/dist-path-resolver.js';
import { SystemSettingsService } from '../services/system-settings-service.js';
import type { SystemSettings } from '../services/system-settings-service.js';
import type { AglitReferenceAccess } from '../services/package/aglit-reference-api-key-service.js';
import { resolveAgentProviderSettings } from '../services/agent/agent-provider-settings.js';

const MAIN_SERVER_PORT = parseInt(process.env.SERVER_PORT || process.env.PORT || '49117', 10);
const MAIN_SERVER_URL = `http://127.0.0.1:${MAIN_SERVER_PORT}`;
const getSystemSettingsService = () =>
  container.resolve<SystemSettingsService>(SystemSettingsService);

async function fetchAgentFromMainServer(agentId: string): Promise<any | null> {
  try {
    const response = await fetch(`${MAIN_SERVER_URL}/api/agents/${encodeURIComponent(agentId)}`);
    if (!response.ok) {
      console.warn(
        `⚠️ [RemoteChatPage] Fallback agent fetch failed for ${agentId}: ${response.status}`
      );
      return null;
    }
    const payload = await response.json();
    return (payload as any)?.agent ?? payload ?? null;
  } catch (error) {
    console.error(`❌ [RemoteChatPage] Error fetching agent ${agentId} from main API:`, error);
    return null;
  }
}

async function resolveInstalledAgent(agentId: string): Promise<any | null> {
  const trimmedAgentId = typeof agentId === 'string' ? agentId.trim() : '';
  if (!trimmedAgentId) {
    return null;
  }

  try {
    const agentService = container.resolve<AgentManagementService>('AgentManagementService');
    const directAgent = await agentService.getAgent(trimmedAgentId, {
      skipProviderHydration: true,
    });
    if (directAgent) {
      return directAgent;
    }

    const allAgents = await agentService.getAllAgents(true);
    const importMatch = allAgents.find(candidate => {
      const importSourceAgentId =
        typeof (candidate as { importSource?: { agentId?: unknown } }).importSource?.agentId ===
          'string' &&
        (candidate as { importSource?: { agentId?: string } }).importSource!.agentId!.trim()
          .length > 0
          ? (candidate as { importSource?: { agentId?: string } }).importSource!.agentId!.trim()
          : null;
      return importSourceAgentId === trimmedAgentId;
    });
    if (importMatch) {
      return importMatch;
    }

    const suffixMatch = allAgents.find(candidate => {
      if (typeof candidate?.id !== 'string') {
        return false;
      }
      const normalizedId = candidate.id.trim();
      return normalizedId.length > 0 && normalizedId.endsWith(`-${trimmedAgentId}`);
    });
    return suffixMatch ?? null;
  } catch (error) {
    console.warn(
      `⚠️ [RemoteChatPage] Failed to resolve installed agent alias for ${agentId}:`,
      error
    );
    return null;
  }
}

export interface ChatResources {
  chatConfig: any;
  fullAgentConfig: any;
}

const sanitizeAgentText = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const INVALID_AGENT_ID_PREFIXES = ['vm-device:'];

const isInvalidAgentId = (agentId: string): boolean => {
  const trimmed = agentId.trim();
  return INVALID_AGENT_ID_PREFIXES.some(prefix => trimmed.startsWith(prefix));
};

const sanitizeAgentIdForBootstrap = (agentId: string): string => {
  const trimmed = agentId.trim();
  if (!trimmed || isInvalidAgentId(trimmed)) {
    return 'agent';
  }
  return trimmed;
};

const sanitizeExamplePhrases = (input: unknown): Array<{ phrase: string; tags?: string[] }> => {
  if (!Array.isArray(input)) {
    return [];
  }

  return input
    .map(entry => {
      if (!entry) {
        return null;
      }
      if (typeof entry === 'string') {
        const trimmed = entry.trim();
        return trimmed ? { phrase: trimmed } : null;
      }
      if (typeof entry === 'object' && typeof (entry as { phrase?: unknown }).phrase === 'string') {
        const trimmed = (entry as { phrase: string }).phrase.trim();
        if (!trimmed) {
          return null;
        }

        // Preserve tags if they exist
        const rawTags = (entry as { tags?: unknown }).tags;
        if (Array.isArray(rawTags)) {
          const sanitizedTags = rawTags
            .filter((tag): tag is string => typeof tag === 'string')
            .map(tag => tag.trim())
            .filter(Boolean);

          return sanitizedTags.length > 0
            ? { phrase: trimmed, tags: sanitizedTags }
            : { phrase: trimmed };
        }

        return { phrase: trimmed };
      }
      return null;
    })
    .filter((value): value is { phrase: string; tags?: string[] } => Boolean(value?.phrase));
};

const buildSafeAgentBootstrapPayload = (agent: any, fallbackId: string) => {
  const safeId =
    typeof fallbackId === 'string' && fallbackId.trim().length > 0 ? fallbackId.trim() : 'agent';
  const base = agent ?? {};
  const description = sanitizeAgentText(base.description);
  const exampleSource = Array.isArray(base.examplePhrases)
    ? base.examplePhrases
    : Array.isArray(base.example_phrases)
      ? base.example_phrases
      : [];
  const model =
    typeof base.model === 'string' && base.model.trim().length > 0 ? base.model.trim() : null;
  const provider =
    typeof base.provider === 'string' && base.provider.trim().length > 0
      ? base.provider.trim()
      : null;

  const sanitizedPhrases = sanitizeExamplePhrases(exampleSource);
  console.log('[RemoteChatUtils] Sanitized example phrases:', {
    agentId: safeId,
    inputCount: exampleSource.length,
    outputCount: sanitizedPhrases.length,
    phrases: sanitizedPhrases,
  });

  return {
    id: safeId,
    name: sanitizeAgentText(base.name) ?? safeId,
    description,
    examplePhrases: sanitizedPhrases,
    ...(model ? { model } : {}),
    ...(provider ? { provider } : {}),
  };
};

const applySystemDefaultsToAgent = (
  agent: AgentConfig | null | undefined,
  systemSettings?: SystemSettings | null
): AgentConfig | null => {
  if (!agent) {
    return agent ?? null;
  }

  const normalizeSetting = (value: unknown): string | null => {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  };

  const systemProvider = normalizeSetting(systemSettings?.providerSettings?.chatProvider);
  const systemModel = normalizeSetting(systemSettings?.providerSettings?.chatModel);

  const resolvedAgentProviderSettings = resolveAgentProviderSettings(agent);
  const currentProvider = normalizeSetting(resolvedAgentProviderSettings.chatProvider);
  const currentModel = normalizeSetting(resolvedAgentProviderSettings.chatModel);

  const needsProvider =
    systemProvider && (!currentProvider || currentProvider.toLowerCase() === 'system');
  const needsModel = systemModel && (!currentModel || currentModel.toLowerCase() === 'system');

  if (!needsProvider && !needsModel) {
    return agent;
  }

  return {
    ...agent,
    providerSettings: {
      ...(agent.providerSettings ?? {}),
      ...(needsProvider ? { chatProvider: systemProvider! as Provider } : {}),
      ...(needsModel ? { chatModel: systemModel! } : {}),
    },
  };
};

const hydrateAgentWithSystemDefaults = async (
  agent: AgentConfig | null | undefined
): Promise<AgentConfig | null> => {
  if (!agent) {
    return agent ?? null;
  }
  try {
    const systemSettingsService = getSystemSettingsService();
    const settings = await systemSettingsService.getSettings();
    return applySystemDefaultsToAgent(agent, settings);
  } catch (error) {
    console.warn('⚠️ [RemoteChat] Failed to apply system defaults to agent config:', error);
    return agent;
  }
};

export const sanitizeChatConfigForClient = (
  config: RemoteAccessChatConfig | null | undefined
): {
  preferences?: {
    showBrowserStream?: boolean;
    showDesktopStream?: boolean;
    showTerminalStream?: boolean;
    hideToolUse?: boolean;
  };
  requireApiKey: boolean;
  authMode: 'api_key' | 'email';
  allowedEmailPatterns: string[];
  activeSessionId: string | null;
  initialMessage: string | null;
  customThemeCss: string | null;
  updatedAt: string;
  remotePublicChatEnabled?: boolean;
  remotePublicChatUrl?: string | null;
  defaultVoiceMode?: boolean;
} | null => {
  if (!config) {
    return null;
  }

  const normalizeBoolean = (value: unknown, fallback: boolean): boolean => {
    return typeof value === 'boolean' ? value : fallback;
  };

  let preferences:
    | {
        showBrowserStream?: boolean;
        showDesktopStream?: boolean;
        showTerminalStream?: boolean;
        hideToolUse?: boolean;
      }
    | undefined;

  if (config.preferences && typeof config.preferences === 'object') {
    const rawPreferences = config.preferences as Partial<ChatStreamPreferences> & {
      showDesktopStream?: boolean;
    } & Record<string, unknown>;

    const normalized: typeof preferences = {
      showBrowserStream: normalizeBoolean(rawPreferences.showBrowserStream, true),
      showTerminalStream: normalizeBoolean(rawPreferences.showTerminalStream, true),
      hideToolUse: normalizeBoolean(rawPreferences.hideToolUse, false),
    };

    if (typeof rawPreferences.showDesktopStream === 'boolean') {
      normalized.showDesktopStream = normalizeBoolean(rawPreferences.showDesktopStream, true);
    }

    preferences = normalized;
  }

  const activeSessionId =
    typeof config.activeSessionId === 'string' && config.activeSessionId.trim().length > 0
      ? config.activeSessionId.trim()
      : null;

  const initialMessage =
    typeof config.initialMessage === 'string' && config.initialMessage.trim().length > 0
      ? config.initialMessage
      : null;

  const customThemeCss =
    typeof config.customThemeCss === 'string' && config.customThemeCss.trim().length > 0
      ? config.customThemeCss
      : null;

  const updatedAt =
    typeof config.updatedAt === 'string' && config.updatedAt.trim().length > 0
      ? config.updatedAt
      : new Date().toISOString();

  return {
    preferences,
    requireApiKey: config.requireApiKey !== false,
    authMode: config.authMode === 'email' ? 'email' : 'api_key',
    allowedEmailPatterns: Array.isArray(config.allowedEmailPatterns)
      ? config.allowedEmailPatterns
      : [],
    activeSessionId,
    initialMessage,
    customThemeCss,
    updatedAt,
    remotePublicChatEnabled:
      typeof config.remotePublicChatEnabled === 'boolean'
        ? config.remotePublicChatEnabled
        : undefined,
    remotePublicChatUrl:
      typeof config.remotePublicChatUrl === 'string' && config.remotePublicChatUrl.trim().length > 0
        ? config.remotePublicChatUrl.trim()
        : null,
    defaultVoiceMode: config.defaultVoiceMode === true ? true : undefined,
  };
};

export async function loadChatResources(agentId: string): Promise<ChatResources> {
  const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
  const agentService = container.resolve<AgentManagementService>('AgentManagementService');

  const fallbackAgentConfig = {
    id: agentId,
    name: agentId,
    remotePublicChatEnabled: true,
  };

  const resolveAgentWithTimeout = async (): Promise<any> => {
    const timeoutMs = 2_000;
    const timeoutPromise = new Promise<null>(resolve => {
      const timer = setTimeout(() => resolve(null), timeoutMs);
      timer.unref?.();
    });

    try {
      const agent = await Promise.race([agentService.getAgent(agentId), timeoutPromise]);
      if (agent) {
        return agent;
      }
    } catch {
      // Fall through to other resolution paths.
    }

    try {
      const installedAgent = await resolveInstalledAgent(agentId);
      if (installedAgent) {
        return installedAgent;
      }

      return await fetchAgentFromMainServer(agentId);
    } catch {
      return fallbackAgentConfig;
    }
  };

  const [chatConfigRaw, fullAgentConfig] = await Promise.all([
    remoteAccessService.getChatConfig(agentId),
    resolveAgentWithTimeout(),
  ]);

  const chatConfig = chatConfigRaw ? { ...chatConfigRaw } : null;
  const agentWithDefaults = await hydrateAgentWithSystemDefaults(fullAgentConfig);

  return { chatConfig, fullAgentConfig: agentWithDefaults };
}

export type RemoteChatScope = 'public' | 'user' | 'workspace';

export interface RenderChatPageOptions {
  agentId: string;
  agent: any;
  chatConfig: any;
  res: Response;
  scope?: RemoteChatScope;
  aglitAccess?: AglitReferenceAccess | null;
}

type BootstrappedWorkspaceResources = {
  agents?: unknown[];
  tasks?: unknown[];
  customTools?: unknown[];
  skills?: unknown[];
  widgets?: unknown[];
  browserProfiles?: unknown[];
  containerProfiles?: unknown[];
  desktopAppProfiles?: unknown[];
};

const VITE_DEV_PORT = process.env.VITE_DESKTOP_APP_PORT || '5174';

const loadRemoteChatIndexHtml = async (
  contextLabel: string,
  fallbackErrorMessage: string
): Promise<string> => {
  const distIndexPath = resolveDesktopIndexHtmlPath();
  const viteOrigins = [`http://localhost:${VITE_DEV_PORT}`];
  const absolutizeViteDevPaths = (markup: string, viteOrigin: string): string => {
    const prefixPatterns = [
      '/@vite/',
      '/@vite-plugin-checker-runtime',
      '/@id/',
      '/@fs/',
      '/@react-refresh',
      '/src/',
      '/node_modules/',
    ];
    let output = markup;
    for (const prefix of prefixPatterns) {
      const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const attrPattern = new RegExp(`([\"'])${escapedPrefix}`, 'g');
      output = output.replace(attrPattern, `$1${viteOrigin}${prefix}`);
      const urlPattern = new RegExp(`url\\((['\"]?)${escapedPrefix}`, 'g');
      output = output.replace(urlPattern, `url($1${viteOrigin}${prefix}`);
    }
    output = output.replace(
      /((?:src|href)=["'])(?:\.\/)?(favicon\.png|logo-icon\.png)(["'])/gi,
      (_match, prefix: string, filename: string, suffix: string) =>
        `${prefix}${viteOrigin}/${filename}${suffix}`
    );
    // Normalize absolute Vite dev URLs that may be emitted with 127.0.0.1 so CSP
    // allows module/HMR scripts under the localhost allow-list.
    const absoluteViteOriginPattern = new RegExp(
      `https?:\\/\\/(?:127\\.0\\.0\\.1|localhost):${VITE_DEV_PORT}`,
      'gi'
    );
    output = output.replace(absoluteViteOriginPattern, viteOrigin);
    return output;
  };

  if (process.env.NODE_ENV !== 'production') {
    for (const viteOrigin of viteOrigins) {
      try {
        const response = await fetch(`${viteOrigin}/`, { cache: 'no-store' });
        if (!response.ok) {
          console.warn(
            `⚠️ [${contextLabel}] Failed to fetch Vite dev HTML from ${viteOrigin}: ${response.status} ${response.statusText}`
          );
          continue;
        }

        const viteHtml = await response.text();
        console.log(`🧭 [${contextLabel}] Using Vite dev HTML from ${viteOrigin}/`);
        // Always rewrite root-relative module paths to the Vite origin so remote pages
        // load modules from the live dev server and receive HMR updates.
        return absolutizeViteDevPaths(viteHtml, viteOrigin);
      } catch (error) {
        console.warn(
          `⚠️ [${contextLabel}] Failed to reach Vite dev server at ${viteOrigin}:`,
          error
        );
      }
    }
  }

  try {
    const fs = await import('fs');
    console.log(`🧭 [${contextLabel}] Using dist HTML from ${distIndexPath}`);
    return fs.readFileSync(distIndexPath, 'utf-8');
  } catch (error) {
    console.error(`❌ [${contextLabel}] Failed to read dist/index.html:`, error);
    console.error(`❌ [${contextLabel}] Attempted path:`, distIndexPath);
    throw new Error(fallbackErrorMessage);
  }
};

const loadBootstrappedWorkspaceResources = async (
  aglitAccess: AglitReferenceAccess | null | undefined
): Promise<BootstrappedWorkspaceResources | null> => {
  const workspaceId =
    typeof aglitAccess?.workspaceId === 'string' ? aglitAccess.workspaceId.trim() : '';
  if (!workspaceId) {
    return null;
  }

  const searchParams = new URLSearchParams();
  if (typeof aglitAccess?.companyId === 'string' && aglitAccess.companyId.trim().length > 0) {
    searchParams.set('companyId', aglitAccess.companyId.trim());
  }
  if (
    typeof aglitAccess?.organizationId === 'string' &&
    aglitAccess.organizationId.trim().length > 0
  ) {
    searchParams.set('organizationId', aglitAccess.organizationId.trim());
  }
  if (typeof aglitAccess?.teamId === 'string' && aglitAccess.teamId.trim().length > 0) {
    searchParams.set('teamId', aglitAccess.teamId.trim());
  }

  const query = searchParams.toString();
  const targetUrl = `${MAIN_SERVER_URL}/system/package-resources/references/${encodeURIComponent(workspaceId)}/resources${
    query ? `?${query}` : ''
  }`;

  try {
    const response = await fetch(targetUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
    });
    if (!response.ok) {
      return null;
    }
    const payload = (await response.json().catch(() => null)) as {
      success?: boolean;
      resources?: BootstrappedWorkspaceResources;
    } | null;
    if (!payload?.success || !payload.resources || typeof payload.resources !== 'object') {
      return null;
    }
    return payload.resources;
  } catch {
    return null;
  }
};

export async function renderChatPage({
  agentId,
  agent,
  chatConfig: _chatConfig,
  res,
  scope = 'public',
  aglitAccess = null,
}: RenderChatPageOptions): Promise<void> {
  const resolvedAgent = await hydrateAgentWithSystemDefaults(agent);
  const safeAgentPayload = buildSafeAgentBootstrapPayload(resolvedAgent, agentId);
  const isDemoComputer = await getSystemSettingsService().isDemoComputer();
  const bootstrapResources = await loadBootstrappedWorkspaceResources(aglitAccess);

  let html = await loadRemoteChatIndexHtml('ChatPage', 'Failed to load chat interface');

  // Strip Cloudflare RUM beacon in dev/local to avoid CORS noise
  html = html.replace(
    /<script[^>]+src=['"]https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js['"][^>]*><\/script>/gi,
    ''
  );

  const pageBasePath =
    scope === 'user'
      ? '/remote-access/user'
      : scope === 'workspace'
        ? '/remote-access/workspaces'
        : '/chats';
  const apiBasePath =
    scope === 'user'
      ? REMOTE_ACCESS_PREFIXES.user
      : scope === 'workspace'
        ? REMOTE_ACCESS_PREFIXES.workspace
        : REMOTE_ACCESS_PREFIXES.public;
  const chatMode = scope === 'user' ? 'user' : scope === 'workspace' ? 'workspace' : 'public';

  const bootstrapStyle = `
    <style id="remote-chat-bootstrap-style">
      html, body {
        background-color: #020617;
        color: #e2e8f0;
        color-scheme: dark;
      }
    </style>`;

  if (html.includes('</head>')) {
    html = html.replace('</head>', `${bootstrapStyle}\n  </head>`);
  } else {
    html = `${bootstrapStyle}\n${html}`;
  }

  // Safely serialize JSON for injection into a <script> tag
  // Escapes match serialize-javascript library + Vite template literal prevention
  // https://github.com/yahoo/serialize-javascript
  const safeJsonForScript = (obj: unknown): string =>
    JSON.stringify(obj)
      .replace(/</g, '\\u003c') // Prevent </script> injection
      .replace(/>/g, '\\u003e') // Prevent HTML injection
      .replace(/\//g, '\\u002f') // Defense-in-depth for </script>
      .replace(/\u2028/g, '\\u2028') // Line separator (valid JSON, invalid JS)
      .replace(/\u2029/g, '\\u2029') // Paragraph separator (valid JSON, invalid JS)
      .replace(/`/g, '\\u0060') // Prevent template literal interpretation
      .replace(/\$/g, '\\u0024'); // Prevent template literal ${} interpretation

  const serializedAgentPayload = safeJsonForScript(safeAgentPayload);
  const serializedChatConfig = safeJsonForScript(sanitizeChatConfigForClient(_chatConfig));
  const sanitizedAgentId = sanitizeAgentIdForBootstrap(agentId);
  const serializedAgentId = safeJsonForScript(sanitizedAgentId);
  const serializedScope = safeJsonForScript(scope);
  const serializedChatMode = safeJsonForScript(chatMode);
  const serializedBasePath = safeJsonForScript(pageBasePath);
  const serializedApiBasePath = safeJsonForScript(apiBasePath);
  const serializedAglitAccess = safeJsonForScript(
    aglitAccess
      ? {
          ...aglitAccess,
          ...(bootstrapResources ? { bootstrapResources } : {}),
        }
      : null
  );
  const serializedIsDemoComputer = safeJsonForScript(isDemoComputer === true);
  const serializedRemoteRuntime = safeJsonForScript({
    enabled: true,
    scope,
    chatMode,
    workspaceId:
      aglitAccess && typeof aglitAccess.workspaceId === 'string' && aglitAccess.workspaceId.trim()
        ? aglitAccess.workspaceId.trim()
        : null,
    pageBasePath,
    apiBasePath,
    capabilities:
      scope === 'user'
        ? {
            canBootstrapAgentStore: true,
            canReadSystemSettings: true,
            canReadUserSettings: true,
            canReadCliAuthStatus: true,
            canReadDependencySetup: true,
            canReadWorkspaceReferenceResources: true,
            canReadHomeWidgets: true,
            canListWorkspaceReferences: true,
          }
        : scope === 'workspace'
          ? {
              canBootstrapAgentStore: false,
              canReadSystemSettings: false,
              canReadUserSettings: false,
              canReadCliAuthStatus: false,
              canReadDependencySetup: false,
              canReadWorkspaceReferenceResources: true,
              canReadHomeWidgets: true,
              canListWorkspaceReferences: true,
            }
          : {
              canBootstrapAgentStore: false,
              canReadSystemSettings: false,
              canReadUserSettings: false,
              canReadCliAuthStatus: false,
              canReadDependencySetup: false,
              canReadWorkspaceReferenceResources: false,
              canReadHomeWidgets: false,
              canListWorkspaceReferences: false,
            },
  });
  const disableCloudflareAnalytics = process.env.NODE_ENV !== 'production' ? 'true' : 'false';

  // Bootstrap script MUST be injected into <head> BEFORE the React bundle loads
  // to set __CHAT_MODE__ before agentStore.ts module initialization runs.
  // Previously injected at </body> which caused a race condition where the React
  // bundle would load and initialize stores before the flag was set.
  const injectedHeadScript = `
    <link rel="icon" type="image/png" href="/favicon.png" />
    <script>
      window.__CHAT_MODE__ = ${serializedChatMode};
      window.__AGENT_ID__ = ${serializedAgentId};
      window.__REMOTE_CHAT_SCOPE__ = ${serializedScope};
      window.__REMOTE_CHAT_BASE_PATH__ = ${serializedBasePath};
      window.__REMOTE_RUNTIME_API_BASE_PATH__ = ${serializedApiBasePath};
      window.__REMOTE_CHAT_LOGO_PATH__ = '/logo.png';
      window.__AGLIT_ACCESS__ = ${serializedAglitAccess};
      window.__AGLIT_DEMO_COMPUTER__ = ${serializedIsDemoComputer};
      window.__REMOTE_RUNTIME__ = ${serializedRemoteRuntime};
      if (${disableCloudflareAnalytics}) {
        window.__AGLIT_DISABLE_CLOUDFLARE_ANALYTICS__ = true;
      }
      (function() {
        if (window.__CHAT_MODE__ !== 'public' && window.__CHAT_MODE__ !== 'workspace') {
          return;
        }

        const publicApiBasePath = ${serializedApiBasePath};
        const workspaceId = (function() {
          try {
            const params = new URLSearchParams(window.location.search);
            const value = params.get('workspaceId');
            return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
          } catch {
            return null;
          }
        })();
        const allowRemoteUserTokenForwarding = (function() {
          try {
            const params = new URLSearchParams(window.location.search);
            return (params.get('tokenType') || '').trim().toLowerCase() === 'oauth';
          } catch {
            return false;
          }
        })();
        const isWorkspaceScopedChat = window.__CHAT_MODE__ === 'workspace';
        const publicApiKey = (function() {
          if (isWorkspaceScopedChat) {
            return null;
          }
          try {
            const params = new URLSearchParams(window.location.search);
            const value = params.get('apiKey');
            return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
          } catch {
            return null;
          }
        })();
        const stablePublicChatSessionHeader = (function() {
          if (isWorkspaceScopedChat) {
            return null;
          }
          if (!workspaceId) {
            return null;
          }
          return 'workspace:' + workspaceId;
        })();
        const blockedHeaderNames = new Set([
          'authorization',
          'x-aglit-authorization',
          'x-aglit-user-token',
          'x-aglit-user-email',
          'x-cloudflare-oauth-email',
          'cf-access-authenticated-user-email',
          'x-aglit-auth-mode',
          'x-aglit-user-id',
          'x-aglit-remote-session',
          'x-aglit-client-instance',
        ]);

        const normalizePath = function(pathname) {
          let normalized = pathname;
          while (normalized.length > 1 && normalized.endsWith('/')) {
            normalized = normalized.slice(0, -1);
          }
          return normalized;
        };

        const isPublicApiUrl = function(inputUrl) {
          try {
            const target = new URL(inputUrl, window.location.origin);
            if (target.origin !== window.location.origin) {
              return false;
            }
            const normalized = normalizePath(target.pathname);
            return (
              normalized === publicApiBasePath ||
              normalized.startsWith(publicApiBasePath + '/')
            );
          } catch {
            return false;
          }
        };

        const withReferenceId = function(inputUrl) {
          if (!workspaceId) {
            return inputUrl;
          }
          try {
            const target = new URL(inputUrl, window.location.origin);
            if (target.origin !== window.location.origin) {
              return inputUrl;
            }

            const normalized = normalizePath(target.pathname);
            if (
              normalized !== publicApiBasePath &&
              !normalized.startsWith(publicApiBasePath + '/')
            ) {
              return inputUrl;
            }

            if (!target.searchParams.has('workspaceId')) {
              target.searchParams.set('workspaceId', workspaceId);
            }

            if (
              typeof inputUrl === 'string' &&
              (inputUrl.startsWith('http://') || inputUrl.startsWith('https://'))
            ) {
              return target.toString();
            }
            return target.pathname + target.search + target.hash;
          } catch {
            return inputUrl;
          }
        };

        const sanitizeHeaders = function(rawHeaders) {
          const headers = new Headers(rawHeaders || {});
          for (const name of blockedHeaderNames) {
            if (
              allowRemoteUserTokenForwarding &&
              (name === 'authorization' ||
                name === 'x-aglit-authorization' ||
                name === 'x-aglit-user-token' ||
                name === 'x-aglit-user-email')
            ) {
              continue;
            }
            headers.delete(name);
          }
          if (publicApiKey && !headers.has('x-api-key')) {
            headers.set('x-api-key', publicApiKey);
          }
          if (
            stablePublicChatSessionHeader &&
            !headers.has('x-aglit-public-chat-session')
          ) {
            headers.set('x-aglit-public-chat-session', stablePublicChatSessionHeader);
          }
          return headers;
        };

        const originalFetch = window.fetch;
        if (typeof originalFetch === 'function') {
          window.fetch = function(input, init) {
            const targetUrl =
              typeof input === 'string'
                ? input
                : input && typeof input.url === 'string'
                  ? input.url
                  : '';
            const targetWithReference = withReferenceId(targetUrl);

            if (!isPublicApiUrl(targetWithReference)) {
              if (targetWithReference !== targetUrl && typeof input === 'string') {
                return originalFetch.call(this, targetWithReference, init);
              }
              return originalFetch.call(this, input, init);
            }

            if (input instanceof Request) {
              const requestWithReference = new Request(targetWithReference, input);
              const nextRequest = new Request(requestWithReference, {
                headers: sanitizeHeaders(init?.headers ?? requestWithReference.headers),
              });
              const nextInit = init ? { ...init } : undefined;
              if (nextInit && Object.prototype.hasOwnProperty.call(nextInit, 'headers')) {
                delete nextInit.headers;
              }
              return originalFetch.call(this, nextRequest, nextInit);
            }

            const nextInit = init ? { ...init } : {};
            nextInit.headers = sanitizeHeaders(nextInit.headers);
            return originalFetch.call(this, targetWithReference, nextInit);
          };
        }

        if (typeof XMLHttpRequest !== 'undefined') {
          const proto = XMLHttpRequest.prototype;
          const originalOpen = proto.open;
          const originalSetRequestHeader = proto.setRequestHeader;
          const originalSend = proto.send;

          proto.open = function(method, url, async, username, password) {
            const targetUrl = typeof url === 'string' ? withReferenceId(url) : url;
            this.__aglitPublicApiTarget__ =
              typeof targetUrl === 'string' ? isPublicApiUrl(targetUrl) : false;
            this.__aglitInjectedPublicApiHeaders__ = false;
            return originalOpen.call(this, method, targetUrl, async, username, password);
          };

          proto.setRequestHeader = function(header, value) {
            if (
              this.__aglitPublicApiTarget__ === true &&
              typeof header === 'string' &&
              blockedHeaderNames.has(header.toLowerCase()) &&
              !(
                allowRemoteUserTokenForwarding &&
                (header.toLowerCase() === 'authorization' ||
                  header.toLowerCase() === 'x-aglit-authorization' ||
                  header.toLowerCase() === 'x-aglit-user-token' ||
                  header.toLowerCase() === 'x-aglit-user-email')
              )
            ) {
              return;
            }
            return originalSetRequestHeader.call(this, header, value);
          };

          proto.send = function(body) {
            if (this.__aglitPublicApiTarget__ === true && !this.__aglitInjectedPublicApiHeaders__) {
              this.__aglitInjectedPublicApiHeaders__ = true;
              if (publicApiKey) {
                try {
                  originalSetRequestHeader.call(this, 'x-api-key', publicApiKey);
                } catch {}
              }
              if (stablePublicChatSessionHeader) {
                try {
                  originalSetRequestHeader.call(
                    this,
                    'x-aglit-public-chat-session',
                    stablePublicChatSessionHeader
                  );
                } catch {}
              }
            }
            return originalSend.call(this, body);
          };
        }
      })();
      (function() {
        try {
          const origin =
            typeof window !== 'undefined' &&
            window.location &&
            typeof window.location.origin === 'string'
              ? window.location.origin
              : '';
          if (origin && !origin.startsWith('file://')) {
            window.__API_BASE_URL__ = origin.replace(/\\/$/, '') + ${serializedApiBasePath};
          } else {
            window.__API_BASE_URL__ = ${serializedApiBasePath};
          }
        } catch {
          window.__API_BASE_URL__ = ${serializedApiBasePath};
        }
      })();
      (function() {
        const hideSplash = function() {
          try {
            const splash = document.getElementById('initial-startup-screen');
            if (!splash) {
              return;
            }
            splash.classList.add('startup-hidden');
            window.setTimeout(function() {
              splash.remove();
            }, 350);
          } catch {
            // best effort
          }
        };
        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', hideSplash, { once: true });
          window.setTimeout(hideSplash, 1200);
        } else {
          hideSplash();
        }
      })();
      window.__AGENT_CONFIG__ = ${serializedAgentPayload};
      window.__PUBLIC_CHAT_CONFIG__ = ${serializedChatConfig};
    </script>
  </head>`;

  const rewriteAssetPaths = (markup: string): string => {
    // Use scope-aware asset path: public chat uses /remote-access/public/assets,
    // user chat uses /remote-access/user/assets
    const absoluteAssets = `${pageBasePath}/assets`;
    let output = markup.replace(
      /((?:src|href)=["'])(?:\.\/|\/)?assets\/([^"'<>]*)/gi,
      (_match, prefix: string, rest: string) => `${prefix}${absoluteAssets}/${rest}`
    );

    output = output.replace(
      /((?:src|href)=["'])(?:\.\/)?(favicon\.png|logo-icon\.png)(["'])/gi,
      (_match, prefix: string, filename: string, suffix: string) => `${prefix}/${filename}${suffix}`
    );

    const urlAssetPattern = /url\((['"]?)(?:\.\/|\/)?assets\/([^)'"]+)(['"]?)\)/gi;
    output = output.replace(
      urlAssetPattern,
      (_match, quote: string = '', rest: string, closing: string = '') =>
        `url(${quote}${absoluteAssets}/${rest}${closing})`
    );

    return output;
  };

  html = rewriteAssetPaths(html).replace('</head>', injectedHeadScript);
  if (resolvedAgent?.name) {
    html = html.replace(/<title>.*?<\/title>/, `<title>${resolvedAgent.name}</title>`);
    if (html.includes('<meta name="description"')) {
      html = html.replace(
        /<meta name="description" content=".*?"/,
        `<meta name="description" content="Chat with ${resolvedAgent.name}"`
      );
    } else {
      html = html.replace(
        '</head>',
        `    <meta name="description" content="Chat with ${resolvedAgent.name}" />\n  </head>`
      );
    }
  }

  if (process.env.AGLIT_DEBUG_REMOTE_CHAT === '1') {
    const scriptMatch = html.match(/src=["']([^"']+index-[^"']+\.js[^"']*)/i);
    if (scriptMatch) {
      console.log('🛰️ [RemoteChat] Serving bundle:', scriptMatch[1]);
    }
  }

  res.setHeader('Content-Type', 'text/html');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Surrogate-Control', 'no-store');
  res.send(html);
}

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1']);
const DEFAULT_APP_DOMAIN = 'app.aglit.ai';
export const APP_CHAT_DOMAIN =
  (process.env.APP_DOMAIN ?? DEFAULT_APP_DOMAIN).trim().toLowerCase() || DEFAULT_APP_DOMAIN;

const normalizeHost = (host?: string): string | null => {
  if (!host || typeof host !== 'string') {
    return null;
  }
  const withoutPort = host.split(':')[0]?.trim().toLowerCase();
  return withoutPort && withoutPort.length > 0 ? withoutPort : null;
};

const isLocalDevHostname = (hostname: string | null): boolean =>
  !!hostname && (LOCAL_HOSTNAMES.has(hostname) || hostname.endsWith('.localhost'));

export const buildPublicChatCookieOptions = (host?: string): CookieOptions => {
  const hostname = normalizeHost(host);

  const base: CookieOptions = {
    httpOnly: true,
    sameSite: 'strict',
    path: '/',
  };

  if (!hostname || isLocalDevHostname(hostname)) {
    // Local development hosts use plain http in dev, including vanity *.localhost domains.
    return {
      ...base,
      secure: false,
      ...(hostname && !LOCAL_HOSTNAMES.has(hostname) ? { domain: hostname } : {}),
    };
  }

  if (hostname === APP_CHAT_DOMAIN) {
    return {
      ...base,
      secure: true,
      domain: APP_CHAT_DOMAIN,
    };
  }

  return {
    ...base,
    secure: true,
    domain: hostname,
  };
};

export function setPublicChatSessionCookie(res: Response, sessionId: string, host?: string): void {
  const cookieOptions = buildPublicChatCookieOptions(host);
  res.cookie(PUBLIC_CHAT_SESSION_COOKIE, sessionId, {
    ...cookieOptions,
    maxAge: PUBLIC_CHAT_SESSION_TTL_MS,
  });
}

export function clearPublicChatSessionCookie(res: Response, host?: string): void {
  const cookieOptions = buildPublicChatCookieOptions(host);
  res.clearCookie(PUBLIC_CHAT_SESSION_COOKIE, cookieOptions);
}

export const buildRemoteSessionCookieOptions = (host?: string): CookieOptions => {
  const options = buildPublicChatCookieOptions(host);
  return {
    ...options,
    sameSite: options.sameSite ?? 'strict',
  };
};

export function setRemoteSessionCookie(res: Response, token: string, host?: string): void {
  const cookieOptions = buildRemoteSessionCookieOptions(host);
  const options =
    REMOTE_SESSION_COOKIE_MAX_AGE_MS && Number.isFinite(REMOTE_SESSION_COOKIE_MAX_AGE_MS)
      ? { ...cookieOptions, maxAge: REMOTE_SESSION_COOKIE_MAX_AGE_MS }
      : cookieOptions;
  res.cookie(REMOTE_SESSION_COOKIE, token, options);
}

export function clearRemoteSessionCookie(res: Response, host?: string): void {
  const cookieOptions = buildRemoteSessionCookieOptions(host);
  res.clearCookie(REMOTE_SESSION_COOKIE, cookieOptions);
}

export interface Render2FAPageOptions {
  res: Response;
  /** Optional external public key passed from mobile app */
  externalPublicKey?: string;
}

/**
 * Render the standalone 2FA verification page.
 * This page can be used by web browsers and mobile WebViews to complete 2FA.
 */
export async function render2FAPage({
  res,
  externalPublicKey,
}: Render2FAPageOptions): Promise<void> {
  let html = await loadRemoteChatIndexHtml('2FAPage', 'Failed to load 2FA interface');

  // Strip Cloudflare RUM beacon in dev/local to avoid CORS noise
  html = html.replace(
    /<script[^>]+src=['"]https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js['"][^>]*><\/script>/gi,
    ''
  );

  const basePath = '/remote-access/user';
  const apiBasePath = `${basePath}/api`;

  const bootstrapStyle = `
    <style id="remote-2fa-bootstrap-style">
      html, body {
        background-color: #020617;
        color: #e2e8f0;
        color-scheme: dark;
      }
    </style>`;

  if (html.includes('</head>')) {
    html = html.replace('</head>', `${bootstrapStyle}\n  </head>`);
  } else {
    html = `${bootstrapStyle}\n${html}`;
  }

  const serializedBasePath = JSON.stringify(basePath).replace(/</g, '\\u003c');
  const serializedApiBasePath = JSON.stringify(apiBasePath).replace(/</g, '\\u003c');
  const serializedExternalPublicKey = externalPublicKey
    ? JSON.stringify(externalPublicKey).replace(/</g, '\\u003c')
    : 'null';
  const disableCloudflareAnalytics = process.env.NODE_ENV !== 'production' ? 'true' : 'false';

  // Bootstrap script for 2FA page - sets mode to 'two-factor' so main.tsx can route appropriately
  const injectedHeadScript = `
    <link rel="icon" type="image/png" href="/favicon.png" />
    <script>
      window.__CHAT_MODE__ = 'two-factor';
      window.__REMOTE_CHAT_SCOPE__ = 'user';
      window.__REMOTE_CHAT_BASE_PATH__ = ${serializedBasePath};
      window.__REMOTE_RUNTIME_API_BASE_PATH__ = ${serializedApiBasePath};
      window.__2FA_EXTERNAL_PUBLIC_KEY__ = ${serializedExternalPublicKey};
      if (${disableCloudflareAnalytics}) {
        window.__AGLIT_DISABLE_CLOUDFLARE_ANALYTICS__ = true;
      }
      (function() {
        try {
          const origin =
            typeof window !== 'undefined' &&
            window.location &&
            typeof window.location.origin === 'string'
              ? window.location.origin
              : '';
          if (origin && !origin.startsWith('file://')) {
            window.__API_BASE_URL__ = origin.replace(/\\/$/, '') + ${serializedApiBasePath};
          } else {
            window.__API_BASE_URL__ = ${serializedApiBasePath};
          }
        } catch {
          window.__API_BASE_URL__ = ${serializedApiBasePath};
        }
      })();
      (function() {
        const hideSplash = function() {
          try {
            const splash = document.getElementById('initial-startup-screen');
            if (!splash) {
              return;
            }
            splash.classList.add('startup-hidden');
            window.setTimeout(function() {
              splash.remove();
            }, 350);
          } catch {
            // best effort
          }
        };
        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', hideSplash, { once: true });
          window.setTimeout(hideSplash, 1200);
        } else {
          hideSplash();
        }
      })();
    </script>
  </head>`;

  const rewriteAssetPaths = (markup: string): string => {
    const absoluteAssets = '/remote-access/user/assets';
    let output = markup.replace(
      /((?:src|href)=["'])(?:\.\/|\/)?assets\/([^"'<>]*)/gi,
      (_match, prefix: string, rest: string) => `${prefix}${absoluteAssets}/${rest}`
    );

    const urlAssetPattern = /url\((['"]?)(?:\.\/|\/)?assets\/([^)'"]+)(['"]?)\)/gi;
    output = output.replace(
      urlAssetPattern,
      (_match, quote: string = '', rest: string, closing: string = '') =>
        `url(${quote}${absoluteAssets}/${rest}${closing})`
    );

    return output;
  };

  html = rewriteAssetPaths(html).replace('</head>', injectedHeadScript);
  html = html.replace(/<title>.*?<\/title>/, '<title>Verify Device - Aglit AI</title>');

  if (html.includes('<meta name="description"')) {
    html = html.replace(
      /<meta name="description" content=".*?"/,
      '<meta name="description" content="Verify your device for Anywhere Access"'
    );
  } else {
    html = html.replace(
      '</head>',
      '    <meta name="description" content="Verify your device for Anywhere Access" />\n  </head>'
    );
  }

  res.setHeader('Content-Type', 'text/html');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Surrogate-Control', 'no-store');
  res.send(html);
}

export const RemoteAccessChatPageService = {
  sanitizeChatConfigForClient,
  loadChatResources,
  renderChatPage,
  render2FAPage,
  buildPublicChatCookieOptions,
  setPublicChatSessionCookie,
  clearPublicChatSessionCookie,
  setRemoteSessionCookie,
  clearRemoteSessionCookie,
};
