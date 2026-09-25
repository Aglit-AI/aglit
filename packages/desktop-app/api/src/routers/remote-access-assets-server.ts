import { CookieOptions, Response } from 'express';
import { container } from 'tsyringe';
import { REMOTE_ACCESS_PREFIXES, type AgentConfig, type Provider } from '@aglit-ai/types';
import { AgentManagementService } from '../services/agent/agent-management-service';
import {
  RemoteAccessService,
  PUBLIC_CHAT_SESSION_COOKIE,
  PUBLIC_CHAT_SESSION_TTL_MS,
} from '../services/remote/remote-access-service';
import {
  REMOTE_SESSION_COOKIE,
  REMOTE_SESSION_COOKIE_MAX_AGE_MS,
} from '../services/remote/remote-session-service';
import type {
  ChatStreamPreferences,
  RemoteAccessChatConfig,
} from '../services/remote/remote-access-service';
import { resolveDesktopHtmlPath } from '../utils/dist-path-resolver';
import { SystemSettingsService } from '../services/system-settings-service';
import type { SystemSettings } from '../services/system-settings-service';
import type { AglitReferenceAccess } from '../services/package/aglit-reference-api-key-service';
import { resolveAgentProviderSettings } from '../services/agent/agent-provider-settings';
import { RemoteAccessResourceLoadCoordinator } from './remote-access-resource-load-coordinator';

const MAIN_SERVER_PORT = parseInt(process.env.SERVER_PORT || process.env.PORT || '49117', 10);
const MAIN_SERVER_URL = `http://127.0.0.1:${MAIN_SERVER_PORT}`;
const getSystemSettingsService = () =>
  container.resolve<SystemSettingsService>(SystemSettingsService);

async function fetchAgentFromMainServer(agentId: string): Promise<any | null> {
  try {
    const response = await fetch(`${MAIN_SERVER_URL}/api/agents/${encodeURIComponent(agentId)}`);
    if (!response.ok) {
      console.warn(
        `⚠️ [RemoteAccessAssetsServer] Fallback agent fetch failed for ${agentId}: ${response.status}`
      );
      return null;
    }
    const payload = await response.json();
    return (payload as any)?.agent ?? payload ?? null;
  } catch (error) {
    console.error(
      `❌ [RemoteAccessAssetsServer] Error fetching agent ${agentId} from main API:`,
      error
    );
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
      `⚠️ [RemoteAccessAssetsServer] Failed to resolve installed agent alias for ${agentId}:`,
      error
    );
    return null;
  }
}

export interface ChatResources {
  chatConfig: any;
  fullAgentConfig: any;
}

const chatResourcesLoadCoordinator = new RemoteAccessResourceLoadCoordinator<ChatResources>(5_000);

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

async function loadChatResourcesUncached(agentId: string): Promise<ChatResources> {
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

export async function loadChatResources(agentId: string): Promise<ChatResources> {
  const cacheKey = agentId.trim();
  return chatResourcesLoadCoordinator.load(cacheKey, () => loadChatResourcesUncached(cacheKey));
}

export type RemoteChatScope = 'public' | 'user' | 'workspace';

export interface RenderChatPageOptions {
  agentId: string;
  agent: any;
  chatConfig: any;
  res: Response;
  scope?: RemoteChatScope;
  aglitAccess?: AglitReferenceAccess | null;
  preferBundledIndexHtml?: boolean;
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
  fallbackErrorMessage: string,
  options?: {
    preferBundledIndexHtml?: boolean;
  }
): Promise<string> => {
  const htmlCandidates = ['index.html'];
  const distIndexPath = resolveDesktopHtmlPath(htmlCandidates);
  const viteOrigins = [`http://127.0.0.1:${VITE_DEV_PORT}`, `http://localhost:${VITE_DEV_PORT}`];
  const ensureViteClientScript = (markup: string, viteOrigin: string): string => {
    void viteOrigin;
    if (markup.includes('/@vite/client')) {
      return markup;
    }
    const viteClientTag = '    <script type="module" src="/@vite/client"></script>\n';
    if (markup.includes('</head>')) {
      return markup.replace('</head>', `${viteClientTag}</head>`);
    }
    return `${viteClientTag}${markup}`;
  };
  const installViteModuleBootstrap = (markup: string): string => {
    const viteClientTagPattern =
      /<script\s+type=["']module["']\s+src=["']\/@vite\/client(?:\?[^"']*)?["']><\/script>\s*/i;
    const mainEntryTagPattern =
      /<script\s+type=["']module["']\s+src=["'](\/src\/main\.tsx(?:\?[^"']*)?)["']><\/script>\s*/i;
    const mainEntryMatch = markup.match(mainEntryTagPattern);
    const entryUrl = mainEntryMatch?.[1] ?? '/src/main.tsx';
    const bootstrapTag = `    <script type="module">
      const postBootstrapMessage = payload => {
        try {
          if (
            window.ReactNativeWebView &&
            typeof window.ReactNativeWebView.postMessage === 'function'
          ) {
            window.ReactNativeWebView.postMessage(JSON.stringify(payload));
          }
        } catch {}
      };

      postBootstrapMessage({
        type: 'webViewModuleScriptStarted',
        assetBase: window.location.origin,
        entryUrl: ${JSON.stringify(entryUrl)},
      });

      try {
        await import('/@vite/client');
        await import(${JSON.stringify(entryUrl)});
      } catch (error) {
        postBootstrapMessage({
          type: 'webViewModuleBootstrapError',
          message:
            error && typeof error === 'object' && 'message' in error
              ? String(error.message)
              : String(error),
          stack:
            error && typeof error === 'object' && 'stack' in error ? String(error.stack) : null,
        });
        throw error;
      }
    </script>\n`;
    let output = markup.replace(viteClientTagPattern, '');
    output = output.replace(mainEntryTagPattern, '');
    if (output.includes(bootstrapTag)) {
      return output;
    }
    if (output.includes('</head>')) {
      return output.replace('</head>', `${bootstrapTag}</head>`);
    }
    return `${bootstrapTag}${output}`;
  };
  const absolutizeViteDevPaths = (markup: string, viteOrigin: string): string => {
    void viteOrigin;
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
      output = output.replace(attrPattern, `$1${prefix}`);
      const urlPattern = new RegExp(`url\\((['\"]?)${escapedPrefix}`, 'g');
      output = output.replace(urlPattern, `url($1${prefix}`);
    }
    output = output.replace(
      /((?:src|href)=["'])(?:\.\/)?(favicon\.png|logo-icon\.png)(["'])/gi,
      (_match, prefix: string, filename: string, suffix: string) => `${prefix}/${filename}${suffix}`
    );
    // Normalize absolute Vite dev URLs back to same-origin proxy paths so remote
    // surfaces stay fully on the remote gateway origin.
    const absoluteViteOriginPattern = new RegExp(
      `https?:\\/\\/(?:127\\.0\\.0\\.1|localhost):${VITE_DEV_PORT}(?=\\/)`,
      'gi'
    );
    output = output.replace(absoluteViteOriginPattern, '');
    if (output.includes('/src/') && !output.includes('/@vite/client')) {
      output = ensureViteClientScript(output, viteOrigin);
    }
    if (output.includes('/src/main.tsx')) {
      return installViteModuleBootstrap(output);
    }
    return output;
  };
  const absolutizeBundledAssetPaths = (markup: string): string => {
    let output = markup.replace(
      /((?:src|href)=["'])(?:\.\/)?assets\//gi,
      (_match, prefix: string) => `${prefix}/assets/`
    );
    output = output.replace(
      /((?:src|href)=["'])(?:\.\/)?(favicon\.png|logo-icon\.png)(["'])/gi,
      (_match, prefix: string, filename: string, suffix: string) => `${prefix}/${filename}${suffix}`
    );
    return output;
  };

  if (process.env.NODE_ENV !== 'production' && options?.preferBundledIndexHtml !== true) {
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
    const bundledHtml = fs.readFileSync(distIndexPath, 'utf-8');
    if (process.env.NODE_ENV !== 'production' && options?.preferBundledIndexHtml !== true) {
      const preferredViteOrigin = viteOrigins[0];
      if (
        bundledHtml.includes('/src/') ||
        bundledHtml.includes('/@vite/') ||
        bundledHtml.includes('/@react-refresh')
      ) {
        console.log(
          `🧭 [${contextLabel}] Rewriting bundled dev HTML module paths to ${preferredViteOrigin}`
        );
        return absolutizeViteDevPaths(bundledHtml, preferredViteOrigin);
      }
    }
    return absolutizeBundledAssetPaths(bundledHtml);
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
  const targetUrl = `${MAIN_SERVER_URL}/workspaces/${encodeURIComponent(workspaceId)}/resources${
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
  preferBundledIndexHtml = false,
}: RenderChatPageOptions): Promise<void> {
  const resolvedAgent = await hydrateAgentWithSystemDefaults(agent);
  const isDemoComputer = await getSystemSettingsService().isDemoComputer();
  const bootstrapResources = await loadBootstrappedWorkspaceResources(aglitAccess);

  let html = await loadRemoteChatIndexHtml('ChatPage', 'Failed to load chat interface', {
    preferBundledIndexHtml,
  });

  // Strip Cloudflare RUM beacon in dev/local to avoid CORS noise
  html = html.replace(
    /<script[^>]+src=['"]https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js['"][^>]*><\/script>/gi,
    ''
  );

  const pageBasePath = scope === 'user' ? '/remote-access' : '/devices';
  const apiBasePath = REMOTE_ACCESS_PREFIXES.remote;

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

  const serializedChatConfig = safeJsonForScript(sanitizeChatConfigForClient(_chatConfig));
  const serializedBasePath = safeJsonForScript(pageBasePath);
  const serializedApiBasePath = safeJsonForScript(apiBasePath);
  const serializedAglitAccess = safeJsonForScript(
    aglitAccess
      ? {
          workspaceId: aglitAccess.workspaceId,
          slug: aglitAccess.slug,
          ...(aglitAccess.displayName ? { displayName: aglitAccess.displayName } : {}),
          ...(aglitAccess.companyId ? { companyId: aglitAccess.companyId } : {}),
          ...(aglitAccess.organizationId ? { organizationId: aglitAccess.organizationId } : {}),
          ...(aglitAccess.teamId ? { teamId: aglitAccess.teamId } : {}),
          ...(aglitAccess.companyName ? { companyName: aglitAccess.companyName } : {}),
          ...(aglitAccess.organizationName
            ? { organizationName: aglitAccess.organizationName }
            : {}),
          ...(aglitAccess.teamName ? { teamName: aglitAccess.teamName } : {}),
          ...(aglitAccess.companyLogoUrl ? { companyLogoUrl: aglitAccess.companyLogoUrl } : {}),
          ...(Array.isArray(aglitAccess.remoteAccessAllowedEmailPatterns)
            ? { remoteAccessAllowedEmailPatterns: aglitAccess.remoteAccessAllowedEmailPatterns }
            : {}),
          ...(aglitAccess.websiteBranding ? { websiteBranding: aglitAccess.websiteBranding } : {}),
          ...(aglitAccess.primaryAssistantAgentId
            ? { primaryAssistantAgentId: aglitAccess.primaryAssistantAgentId }
            : {}),
          ...(aglitAccess.apiKeyId ? { apiKeyId: aglitAccess.apiKeyId } : {}),
          ...(aglitAccess.apiKeyName ? { apiKeyName: aglitAccess.apiKeyName } : {}),
          ...(bootstrapResources ? { bootstrapResources } : {}),
        }
      : null
  );
  const serializedIsDemoComputer = safeJsonForScript(isDemoComputer === true);
  const serializedRemoteRuntime = safeJsonForScript({
    enabled: true,
    workspaceId:
      aglitAccess && typeof aglitAccess.workspaceId === 'string' && aglitAccess.workspaceId.trim()
        ? aglitAccess.workspaceId.trim()
        : null,
    pageBasePath,
    apiBasePath,
    authReady: scope === 'user',
  });
  const disableCloudflareAnalytics = process.env.NODE_ENV !== 'production' ? 'true' : 'false';

  const injectedHeadScript = `
    <link rel="icon" type="image/png" href="/favicon.png" />
    <script>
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
      window.__PUBLIC_CHAT_CONFIG__ = ${serializedChatConfig};
    </script>
  </head>`;

  const rewriteAssetPaths = (markup: string): string => {
    const absoluteAssets = '/assets';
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
const DEFAULT_APP_DOMAIN = 'console.aglit.ai';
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

  const basePath = '/remote-access';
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

  const injectedHeadScript = `
    <link rel="icon" type="image/png" href="/favicon.png" />
    <script>
      window.__REMOTE_CHAT_BASE_PATH__ = ${serializedBasePath};
      window.__REMOTE_RUNTIME_API_BASE_PATH__ = ${serializedApiBasePath};
      window.__REMOTE_RUNTIME__ = {
        enabled: true,
        workspaceId: null,
        pageBasePath: ${serializedBasePath},
        apiBasePath: ${serializedApiBasePath},
        authReady: true
      };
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
    </script>
  </head>`;

  const rewriteAssetPaths = (markup: string): string => {
    const absoluteAssets = '/remote-access/assets';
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

export const RemoteAccessAssetsServer = {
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
