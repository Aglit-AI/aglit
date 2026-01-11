import * as crypto from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { container } from 'tsyringe';

import type { Provider } from '@aglit-ai/types';
import { AgentManagementService } from '../services/agent/agent-management-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { WarmSessionManager } from '../services/core/warm-session-manager';
import { SystemSettingsService } from '../services/system-settings-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import type { RouteDefinition } from '../utils/route-registry';
import { createTypedHandler } from '../utils/typed-handler';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? console.log.bind(console)
  : () => undefined;

export interface AgentRouterDependencies {
  agentManagementService?: AgentManagementService; // Optional - will create new if not provided
}

export function createAgentRouter(deps: AgentRouterDependencies, config: BaseRouterConfig) {
  const ipcRouter = new BaseRouter({ ...config, mode: 'ipc' });
  const restRouter = new BaseRouter({ ...config, mode: 'rest' });

  // Initialize services - use provided services or resolve from container
  const agentManagementService =
    deps.agentManagementService || container.resolve(AgentManagementService);
  const storageManager = container.resolve<FileStorageManager>('FileStorageManager');
  const warmSessionManager = container.resolve(WarmSessionManager);
  const systemSettingsService = container.resolve(SystemSettingsService);

  const normalizeProvider = (provider: string | undefined): Provider | undefined => {
    if (!provider) return undefined;
    const normalized = provider.toLowerCase();
    if (normalized === 'anthropic') return 'claude';
    if (normalized === 'openai') return 'codex';
    if (normalized === 'google') return 'gemini';
    if (normalized === 'claude' || normalized === 'codex' || normalized === 'gemini')
      return normalized as Provider;
    return undefined;
  };

  // MCP-compliant tools execution endpoint with optional streaming
  const executeToolHandler = (req: any, res: any) => {
    verboseLog(
      '🔧 [AgentRouter] Direct tool execution via /agents/:agentId/tools/execute endpoint'
    );
    return agentManagementService.executeAgentTool(req, res);
  };

  // Versioned tool execution endpoints
  const executeVersionedToolHandler = (req: any, res: any) => {
    // Add version to request for processing
    req.body._meta = { ...req.body._meta, agentVersion: req.params.version };
    return agentManagementService.executeAgentTool(req, res);
  };

  const executeLatestToolHandler = (req: any, res: any) => {
    // Add 'latest' version to request for processing
    req.body._meta = { ...req.body._meta, agentVersion: 'latest' };
    return agentManagementService.executeAgentTool(req, res);
  };

  // Execute one-shot command handler with streaming
  const initializeSessionHandler = createTypedHandler<'/agents/{agentId}/sessions/init', 'post'>(
    async (req, res) => {
      try {
        const { agentId } = req.params;
        const { provider, model, context } = req.body ?? {};

        let sessionContext: string | null = null;
        if (context !== undefined && context !== null) {
          if (typeof context !== 'string') {
            return res.status(400).json({ error: 'context must be a string' });
          }
          const trimmed = context.trim();
          sessionContext = trimmed.length > 0 ? trimmed : null;
        }

        // Load agent config to determine provider and model
        let agentConfig: any = null;
        let agentVersion: number | null = null;
        try {
          agentConfig = await agentManagementService.getAgent(agentId);
          agentVersion = agentConfig?.version ?? null;
        } catch (versionError) {
          console.warn(
            `⚠️ [AgentRouter] Failed to resolve agent version for ${agentId}:`,
            versionError
          );
        }

        // Determine provider: request > agent config > system settings > error
        let normalizedProvider: Provider;
        let providerSource: 'session' | 'agent' | 'system';
        if (provider) {
          normalizedProvider = normalizeProvider(provider) as Provider;
          providerSource = 'session';
        } else if (agentConfig?.providerSettings?.chatProvider) {
          normalizedProvider = normalizeProvider(
            agentConfig.providerSettings.chatProvider
          ) as Provider;
          providerSource = 'agent';
        } else {
          // Try system settings
          try {
            const systemSettings = await systemSettingsService.getSettings();
            const systemProvider = systemSettings.providerSettings?.chatProvider;
            if (systemProvider) {
              normalizedProvider = normalizeProvider(systemProvider) as Provider;
              providerSource = 'system';
            } else {
              return res.status(400).json({
                error:
                  'No provider configured. Please configure a provider in agent settings or system settings.',
              });
            }
          } catch {
            return res.status(400).json({
              error:
                'No provider configured. Please configure a provider in agent settings or system settings.',
            });
          }
        }

        // Determine model: agent config > system settings > null
        let normalizedModel: string | null = null;
        if (model && model.trim()) {
          normalizedModel = model.trim();
        } else if (agentConfig?.providerSettings?.chatModel) {
          normalizedModel = agentConfig.providerSettings.chatModel;
        } else {
          // Try system settings
          try {
            const systemSettings = await systemSettingsService.getSettings();
            normalizedModel = systemSettings.providerSettings?.chatModel ?? null;
          } catch {
            normalizedModel = null;
          }
        }

        let warmRecord: any = null;
        try {
          warmRecord = await warmSessionManager.reserveWarmSession(
            agentId,
            normalizedProvider,
            normalizedModel,
            providerSource,
            agentVersion,
            sessionContext
          );
        } catch (warmError) {
          console.warn(
            '⚠️ [AgentRouter] Warm session reservation failed, falling back to cold start:',
            warmError
          );
        }

        if (warmRecord) {
          if (warmRecord.agentVersion !== undefined) {
            agentVersion = warmRecord.agentVersion ?? null;
          }
          res.json({
            success: true,
            sessionId: warmRecord.sessionId,
            provider: warmRecord.lastProvider ?? normalizedProvider,
            model: warmRecord.lastModel ?? normalizedModel,
            agentVersion,
          });
          return;
        }

        const sessionId = crypto.randomUUID();
        const sessionPath = storageManager.getFullFilePath([
          'agents',
          agentId,
          'sessions',
          sessionId,
        ]);
        await fs.mkdir(sessionPath, { recursive: true });

        const sessionConfigPath = path.join(sessionPath, 'session-config.json');
        const now = new Date().toISOString();
        const sessionConfig = {
          providerSettings: {
            chatProvider: normalizedProvider,
            chatModel: normalizedModel,
            visionProvider: normalizedProvider,
            visionModel: normalizedModel,
          },
          providerSource,
          visionProviderSource: providerSource,
          createdAt: now,
          updatedAt: now,
          context: sessionContext,
        };

        await fs.writeFile(sessionConfigPath, JSON.stringify(sessionConfig, null, 2), 'utf-8');

        res.json({
          success: true,
          sessionId,
          provider: normalizedProvider,
          model: normalizedModel,
        });
      } catch (error) {
        console.error('❌ [AgentRouter] Failed to initialize session:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to initialize session',
        });
      }
    }
  );

  // Register routes
  // NOTE: All agent management is now via p1_system_agent tool.
  // Tool approval is now via p1_system tool (approve/reject actions).
  // Only tool execution and session init routes remain here.
  const routes: RouteDefinition[] = [
    // Tool execution endpoints
    { path: '/:agentId/tools/execute', method: 'POST', handler: executeToolHandler },
    {
      path: '/:agentId/v:version/tools/execute',
      method: 'POST',
      handler: executeVersionedToolHandler,
    },
    { path: '/:agentId/latest/tools/execute', method: 'POST', handler: executeLatestToolHandler },
    // Session initialization
    { path: '/:agentId/sessions/init', method: 'POST', handler: initializeSessionHandler },
  ];

  ipcRouter.registerRoutes(routes);

  const allowRestToolExecute =
    process.env.AGLIT_ALLOW_TOOL_EXECUTE_REST === 'true' ||
    (process.env.AGLIT_SEPARATE_API === '1' && process.env.AGLIT_API_MODE === 'hmr');

  const isLoopbackRequest = (req: any) => {
    const ip = req.ip || req.socket?.remoteAddress || '';
    return ip === '127.0.0.1' || ip === '::1' || ip.endsWith('127.0.0.1');
  };

  const wrapLocalProxyHandler =
    (handler: RouteDefinition['handler']) =>
    async (req: any, res: any) => {
      if (process.env.AGLIT_SEPARATE_API === '1' && process.env.AGLIT_API_MODE === 'hmr') {
        const headerValue =
          (typeof req.get === 'function' ? req.get('x-aglit-ipc-proxy') : undefined) ||
          req.headers?.['x-aglit-ipc-proxy'];
        if (headerValue !== '1' || !isLoopbackRequest(req)) {
          res.status(403).json({
            error: 'forbidden',
            message: 'Tool execution is restricted to local IPC proxy requests in dev.',
          });
          return;
        }
      }
      await handler(req, res);
    };

  // REST tool execution is disabled by default; only enable when explicitly opted-in.
  if (allowRestToolExecute) {
    const restRoutes = routes.map(route => ({
      ...route,
      handler: wrapLocalProxyHandler(route.handler),
    }));
    restRouter.registerRoutes(restRoutes);
  }

  // NOTE: Tool execution and session initialization are IPC-only by default.
  // REST routes are deliberately not registered unless AGLIT_ALLOW_TOOL_EXECUTE_REST is set.
  // If you see "404 not found" errors for these endpoints, update the code to use IPC via
  // window.electronAPI.invoke('api', { method: 'POST', path, body })

  return restRouter.getRouter();
}
