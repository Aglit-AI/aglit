import { CookieOptions, Response } from 'express';
import { container } from 'tsyringe';
import { AgentManagementService } from '../services/agent/agent-management-service.js';
import {
  RemoteAccessService,
  PUBLIC_CHAT_SESSION_COOKIE,
  PUBLIC_CHAT_SESSION_TTL_MS,
} from '../services/remote/remote-access-service.js';
import { resolveDesktopIndexHtmlPath } from '../utils/dist-path-resolver.js';

export interface ChatResources {
  chatConfig: any;
  fullAgentConfig: any;
}

export async function loadChatResources(agentId: string): Promise<ChatResources> {
  const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
  const agentService = container.resolve<AgentManagementService>('AgentManagementService');

  const [chatConfigRaw, fullAgentConfig] = await Promise.all([
    remoteAccessService.getChatConfig(agentId),
    agentService.getAgent(agentId),
  ]);

  const chatConfig = chatConfigRaw ? { ...chatConfigRaw } : null;

  return { chatConfig, fullAgentConfig };
}

export type RemoteChatScope = 'public' | 'user';

export interface RenderChatPageOptions {
  agentId: string;
  agent: any;
  chatConfig: any;
  res: Response;
  scope?: RemoteChatScope;
}

export async function renderChatPage({
  agentId,
  agent,
  chatConfig,
  res,
  scope = 'public',
}: RenderChatPageOptions): Promise<void> {
  const fs = await import('fs');
  const distIndexPath = resolveDesktopIndexHtmlPath();

  const baseAgent = agent ?? {};
  const agentPayload = {
    id: agentId,
    name: typeof baseAgent?.name === 'string' ? baseAgent.name : agentId,
    shortDescription:
      typeof baseAgent?.shortDescription === 'string' ? baseAgent.shortDescription : null,
    description: typeof baseAgent?.description === 'string' ? baseAgent.description : null,
    examplePhrases: Array.isArray(baseAgent?.examplePhrases) ? baseAgent.examplePhrases : [],
    toolIds: Array.isArray(baseAgent?.toolIds) ? baseAgent.toolIds : [],
    remotePublicChatEnabled:
      baseAgent?.remotePublicChatEnabled ?? agent?.remotePublicChatEnabled ?? true,
    isPublicChat: true,
  };
  const allowLocalRemoteChat = process.env.AGLIT_ALLOW_LOCAL_REMOTE_CHAT === '1';

  let html: string;
  try {
    html = fs.readFileSync(distIndexPath, 'utf-8');
  } catch (error) {
    console.error('❌ [ChatPage] Failed to read dist/index.html:', error);
    console.error('❌ [ChatPage] Attempted path:', distIndexPath);
    throw new Error('Failed to load chat interface');
  }

  const basePath = scope === 'user' ? '/remote-access/user' : '/remote-access/public';
  const apiBasePath = `${basePath}/api`;
  const assetsPath = `${basePath}/assets`;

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

  const serializedAgentPayload = JSON.stringify(agentPayload).replace(/</g, '\\u003c');
  const serializedChatConfig = JSON.stringify(chatConfig ?? null).replace(/</g, '\\u003c');
  const serializedAgentId = JSON.stringify(agentId).replace(/</g, '\\u003c');
  const serializedScope = JSON.stringify(scope).replace(/</g, '\\u003c');
  const serializedBasePath = JSON.stringify(basePath).replace(/</g, '\\u003c');
  const serializedApiBasePath = JSON.stringify(apiBasePath).replace(/</g, '\\u003c');

  const injectedScript = `
    <script>
      window.__PUBLIC_CHAT_MODE__ = ${scope === 'public' ? 'true' : 'false'};
      window.__AGENT_ID__ = ${serializedAgentId};
      window.__REMOTE_CHAT_SCOPE__ = ${serializedScope};
      window.__REMOTE_CHAT_BASE_PATH__ = ${serializedBasePath};
      window.__REMOTE_CHAT_API_BASE_PATH__ = ${serializedApiBasePath};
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
      window.__AGENT_CONFIG__ = ${serializedAgentPayload};
      window.__PUBLIC_CHAT_CONFIG__ = ${serializedChatConfig};
      window.__ALLOW_LOCAL_REMOTE_CHAT__ = ${allowLocalRemoteChat ? 'true' : 'false'};
    </script>
  </body>`;

  const rewriteAssetPaths = (markup: string): string => {
    const cleanedAssets = assetsPath.replace(/\/$/, '');
    let output = markup.replace(/(["'(=])\/?assets\//g, (_match, prefix: string) => `${prefix}${cleanedAssets}/`);

    const assetBacktickPattern = /(`)\/?assets\//g;
    output = output.replace(assetBacktickPattern, (_match, prefix: string) => `${prefix}${cleanedAssets}/`);

    const urlAssetPattern = /url\((['"]?)(?:\.\/)?assets\//gi;
    output = output.replace(urlAssetPattern, (_match, quote: string = '') => `url(${quote}${cleanedAssets}/`);

    const urlBacktickPattern = new RegExp('url\((`)(?:\./)?assets\/', 'gi');
    output = output.replace(urlBacktickPattern, (_match, quote: string) => `url(${quote}${cleanedAssets}/`);

    return output;
  };

  html = rewriteAssetPaths(html).replace('</body>', injectedScript);
  if (agent?.name) {
    html = html.replace(/<title>.*?<\/title>/, `<title>${agent.name}</title>`);
    if (html.includes('<meta name="description"')) {
      html = html.replace(
        /<meta name="description" content=".*?"/,
        `<meta name="description" content="Chat with ${agent.name}"`
      );
    } else {
      html = html.replace(
        '</head>',
        `    <meta name="description" content="Chat with ${agent.name}" />\n  </head>`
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

export const buildPublicChatCookieOptions = (host?: string): CookieOptions => {
  const hostname = normalizeHost(host);

  const base: CookieOptions = {
    httpOnly: true,
    sameSite: 'strict',
    path: '/',
  };

  if (!hostname || LOCAL_HOSTNAMES.has(hostname)) {
    // Local development (http://localhost / 127.0.0.1) cannot store secure cookies.
    return {
      ...base,
      secure: false,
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
    domain: APP_CHAT_DOMAIN,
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
