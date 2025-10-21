import { Response } from 'express';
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
  mapping: any;
}

export async function loadChatResources(agentId: string): Promise<ChatResources> {
  const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
  const agentService = container.resolve<AgentManagementService>('AgentManagementService');

  const [chatConfigRaw, mapping, fullAgentConfig] = await Promise.all([
    remoteAccessService.getChatConfig(agentId),
    remoteAccessService.getRemoteAccessMapping(agentId),
    agentService.getAgent(agentId),
  ]);

  const chatConfig = chatConfigRaw ? { ...chatConfigRaw } : null;

  if (mapping?.userChatEnabled && chatConfig && chatConfig.remoteUserChatEnabled !== true) {
    chatConfig.remoteUserChatEnabled = true;
    chatConfig.remoteUserChatUrl = mapping.userChatUrl ?? chatConfig.remoteUserChatUrl ?? null;
  }

  return { chatConfig, mapping, fullAgentConfig };
}

export interface RenderChatPageOptions {
  agentId: string;
  agent: any;
  chatConfig: any;
  res: Response;
}

export async function renderChatPage({
  agentId,
  agent,
  chatConfig,
  res,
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
    examplePhrases: Array.isArray(baseAgent?.examplePhrases)
      ? baseAgent.examplePhrases
      : [],
    toolIds: Array.isArray(baseAgent?.toolIds) ? baseAgent.toolIds : [],
    remotePublicChatEnabled:
      baseAgent?.remotePublicChatEnabled ?? agent?.remotePublicChatEnabled ?? true,
    remoteUserChatEnabled: baseAgent?.remoteUserChatEnabled ?? agent?.remoteUserChatEnabled ?? false,
    isPublicChat: true,
  };

  let html: string;
  try {
    html = fs.readFileSync(distIndexPath, 'utf-8');
  } catch (error) {
    console.error('❌ [ChatPage] Failed to read dist/index.html:', error);
    console.error('❌ [ChatPage] Attempted path:', distIndexPath);
    throw new Error('Failed to load chat interface');
  }

  const serializedAgentPayload = JSON.stringify(agentPayload).replace(/</g, '\\u003c');
  const serializedChatConfig = JSON.stringify(chatConfig ?? null).replace(/</g, '\\u003c');

  const injectedScript = `
    <script>
      window.__PUBLIC_CHAT_MODE__ = true;
      window.__AGENT_ID__ = '${agentId}';
      window.__API_BASE_URL__ = '';
      window.__AGENT_CONFIG__ = ${serializedAgentPayload};
      window.__PUBLIC_CHAT_CONFIG__ = ${serializedChatConfig};
    </script>
  </body>`;

  html = html.replace('</body>', injectedScript);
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

  res.setHeader('Content-Type', 'text/html');
  res.send(html);
}

export function setPublicChatSessionCookie(res: Response, sessionId: string): void {
  res.cookie(PUBLIC_CHAT_SESSION_COOKIE, sessionId, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
    maxAge: PUBLIC_CHAT_SESSION_TTL_MS,
  });
}

export function clearPublicChatSessionCookie(res: Response): void {
  res.clearCookie(PUBLIC_CHAT_SESSION_COOKIE, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
  });
}
