/**
 * mcp-sse-router.ts
 *
 * SSE-based MCP server endpoint for persistent connections.
 * This allows Gemini CLI to connect via HTTP/SSE instead of spawning
 * a new stdio subprocess for each message, reducing TTFT significantly.
 *
 * Usage:
 * 1. Start desktop app with dev server
 * 2. Configure Gemini to use SSE transport:
 *    gemini mcp add aglit http://localhost:49217/mcp/sse --transport sse --trust
 */

import { Router, Request, Response } from 'express';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import type { AnyObjectSchema } from '@modelcontextprotocol/sdk/server/zod-compat.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { container } from 'tsyringe';

import { ToolsProviderService } from '../services/tool/tools-provider-service';
import { AgentManagementService } from '../services/agent/agent-management-service';
import { SystemSettingsService } from '../services/system-settings-service';
import { executeTool } from '@aglit-ai/sdk';
import { ALWAYS_ENABLED_TOOL_IDS, AgentToolContext, ExtendedJSONSchema } from '@aglit-ai/types';
import { addFrameworkParamsToSchema } from '../utils/tool-reason-schema';
import {
  applyAlwaysAllowedActionsForTool,
  filterInputSchemaByAllowedActions,
  resolveAllowedActionsFromToolContexts,
} from '../utils/tool-action-allowlist';
import { shouldDisableMcpDescriptorApprovalForTool } from '../utils/mcp-descriptor-approval';
import { listToolIdentifierCandidates } from '../utils/tool-identifier-candidates';

const router = Router();

// Store active SSE transports by session ID
const activeTransports = new Map<string, SSEServerTransport>();
const activeServers = new Map<string, Server>();

// Tool alias mapping (same as stdio server)
const toolAliasToOriginal = new Map<string, string>();
const originalToAlias = new Map<string, string>();

const asMcpRequestSchema = (schema: unknown): AnyObjectSchema => {
  return schema as AnyObjectSchema;
};

type ToolApprovalMode = 'all' | 'read_only' | 'intelligent' | 'none';

async function getToolApprovalModeForMcpSse(): Promise<ToolApprovalMode> {
  try {
    const settingsService = container.resolve(SystemSettingsService);
    const mode = await settingsService.getToolApprovalMode();
    if (mode === 'all' || mode === 'read_only' || mode === 'intelligent' || mode === 'none') {
      return mode;
    }
  } catch (error) {
    console.warn('[MCP-SSE] Failed to read tool approval mode; defaulting to intelligent', error);
  }

  return 'intelligent';
}

function sanitizeToolName(name: string): string {
  // Replace invalid characters with underscores
  return name.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function registerToolAlias(originalName: string): string {
  const sanitized = sanitizeToolName(originalName);
  if (sanitized !== originalName) {
    toolAliasToOriginal.set(sanitized, originalName);
    originalToAlias.set(originalName, sanitized);
  }
  return sanitized;
}

function resolveOriginalToolName(aliasOrOriginal: string): string {
  return toolAliasToOriginal.get(aliasOrOriginal) || aliasOrOriginal;
}

function removeApprovalRequestFromSchema(
  schema: ExtendedJSONSchema | undefined
): ExtendedJSONSchema {
  if (!schema || typeof schema !== 'object') {
    return (schema ?? { type: 'object' }) as ExtendedJSONSchema;
  }
  const candidate = schema as ExtendedJSONSchema;
  const properties =
    candidate.properties && typeof candidate.properties === 'object'
      ? { ...candidate.properties }
      : null;
  if (properties && 'x_aglit_ai_approval_request' in properties) {
    delete properties.x_aglit_ai_approval_request;
  }
  const required = Array.isArray(candidate.required)
    ? candidate.required.filter(
        field => typeof field === 'string' && field !== 'x_aglit_ai_approval_request'
      )
    : undefined;
  const nextSchema: ExtendedJSONSchema = {
    ...candidate,
    ...(properties ? { properties } : {}),
  };
  if (required !== undefined) {
    nextSchema.required = required;
  }
  return nextSchema;
}

type ToolExecutionResponse = {
  result?: Record<string, unknown>;
  error?: { message?: string; data?: unknown };
};

function buildToolErrorResult(error: ToolExecutionResponse['error']) {
  const message =
    typeof error?.message === 'string' && error.message.trim().length > 0
      ? error.message.trim()
      : 'Tool execution failed';
  const dataText = error?.data !== undefined ? `\n\n${JSON.stringify(error.data, null, 2)}` : '';
  return {
    content: [
      {
        type: 'text',
        text: `${message}${dataText}`,
      },
    ],
    isError: true,
  };
}

function normalizeToolResult(response: ToolExecutionResponse | null | undefined) {
  if (!response) {
    return {
      content: [{ type: 'text', text: 'Tool execution failed (no response)' }],
      isError: true,
    };
  }
  if (response.error) {
    return buildToolErrorResult(response.error);
  }
  const result = response.result as any;
  if (result && typeof result === 'object' && Array.isArray(result.content)) {
    return result;
  }
  const text = typeof result === 'string' ? result : JSON.stringify(result ?? null, null, 2);
  return {
    content: [{ type: 'text', text }],
    isError: (result as any)?.isError === true,
  };
}

/**
 * Setup MCP handlers for a server instance.
 */
function setupMCPHandlers(
  server: Server,
  agentId: string,
  sessionId: string,
  toolsProviderService: ToolsProviderService,
  agentManagementService: AgentManagementService
) {
  const toolRequiresApprovalMap = new Map<string, boolean>();

  server.setRequestHandler(asMcpRequestSchema(ListToolsRequestSchema), async () => {
    console.log(`[MCP-SSE] ListTools for agent: ${agentId}, session: ${sessionId}`);

    try {
      // Get agent configuration
      const agent = await agentManagementService.getAgent(agentId);
      if (!agent) {
        throw new Error(`Agent not found: ${agentId}`);
      }

      // Get tool IDs from agent config
      const agentToolIds = agent.toolIds || [];
      const toolIdSet = new Set<string>([...agentToolIds, ...ALWAYS_ENABLED_TOOL_IDS]);
      const toolContexts: Partial<Record<string, Partial<AgentToolContext>>> =
        agent.toolIdToAgentSpecificToolContext || {};
      const defaultContext: Partial<AgentToolContext> = toolContexts.__default__ || {};

      // Filter out remote_mcp_only tools
      const toolIds = Array.from(toolIdSet).filter(id => {
        const ctx = toolContexts[id];
        return ctx?.remote_mcp_only !== true;
      });

      console.log(`[MCP-SSE] Agent has ${toolIds.length} tools`);

      // Fetch tool metadata
      const allTools = await toolsProviderService.getAllProviderTools();
      const toolIdLookup = new Set(toolIds);
      const toolApprovalMode = await getToolApprovalModeForMcpSse();

      const tools = toolIds.map((stableId: string) => {
        const context: Partial<AgentToolContext> = toolContexts[stableId] || {};
        const stableCandidates = new Set(
          listToolIdentifierCandidates(stableId).map(candidate => candidate.toLowerCase())
        );
        const toolMetadata = allTools.find((t: any) => {
          const metadataCandidates = [
            ...listToolIdentifierCandidates(typeof t?.id === 'string' ? t.id : undefined),
            ...listToolIdentifierCandidates(typeof t?.name === 'string' ? t.name : undefined),
          ].map(candidate => candidate.toLowerCase());
          return metadataCandidates.some(candidate => stableCandidates.has(candidate));
        });

        const normalizedStableId =
          typeof stableId === 'string' ? stableId.trim().toLowerCase() : '';
        const shouldUseStableToolIdAsName = normalizedStableId.startsWith('custom_');
        const fullToolName = shouldUseStableToolIdAsName
          ? stableId
          : toolMetadata?.name || stableId;
        const sanitizedName = registerToolAlias(fullToolName);
        const requiresApprovalFlag =
          context?.requires_approval === true &&
          !shouldDisableMcpDescriptorApprovalForTool(stableId);
        const effectiveRequiresApproval = requiresApprovalFlag && toolApprovalMode === 'all';
        toolRequiresApprovalMap.set(sanitizedName, effectiveRequiresApproval);

        const fallbackDescription =
          context.customDescription || toolMetadata?.description || `Tool: ${fullToolName}`;
        const decoratedDescription = effectiveRequiresApproval
          ? `${fallbackDescription}\n\n⚠️ This tool requires manual approval before it will run.`
          : fallbackDescription;

        const rawReasonMetadata = context.reason;
        const rawDefaultReasonMetadata = defaultContext.reason;
        const stringReason =
          typeof rawReasonMetadata === 'string' ? rawReasonMetadata.trim() : undefined;
        const defaultStringReason =
          typeof rawDefaultReasonMetadata === 'string'
            ? rawDefaultReasonMetadata.trim()
            : undefined;

        const baseSchema =
          toolMetadata?.inputSchema ||
          ({
            type: 'object',
            properties: {},
            required: [],
          } as any);
        const allowedActions = applyAlwaysAllowedActionsForTool(
          stableId,
          resolveAllowedActionsFromToolContexts(context, defaultContext)
        );
        const propertiesByAction = toolMetadata?.propertiesByAction;
        const actionFilteredSchema =
          allowedActions !== null
            ? filterInputSchemaByAllowedActions(baseSchema, allowedActions, {
                propertiesByAction,
              })
            : baseSchema;
        const inputSchema = addFrameworkParamsToSchema(actionFilteredSchema, {
          reasonDescription:
            stringReason && stringReason.toLowerCase() !== 'required'
              ? stringReason
              : defaultStringReason && defaultStringReason.toLowerCase() !== 'required'
                ? defaultStringReason
                : undefined,
          includeApprovalRequest: effectiveRequiresApproval,
          requiredParams: effectiveRequiresApproval
            ? [
                'x_aglit_ai_tool_reason',
                'x_aglit_ai_risk_score',
                'x_aglit_ai_approval_request',
              ]
            : ['x_aglit_ai_tool_reason', 'x_aglit_ai_risk_score'],
        });

        return {
          name: sanitizedName,
          description: decoratedDescription,
          inputSchema,
        };
      });

      console.log(`[MCP-SSE] Returning ${tools.length} tools`);
      return { tools };
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      console.error(`[MCP-SSE] Failed to fetch tools: ${errorMsg}`);
      throw new Error(`Failed to fetch tools: ${errorMsg}`);
    }
  });

  server.setRequestHandler(asMcpRequestSchema(CallToolRequestSchema), async (request: any) => {
    try {
      const aliasName = request.params.name;
      const toolId = resolveOriginalToolName(aliasName);
      const args = request.params.arguments || {};
      const buildFriendlyReason = (toolName: string, toolArgs: Record<string, any>): string => {
        const action = typeof toolArgs.action === 'string' ? toolArgs.action.toLowerCase() : '';
        const normalized = toolName.toLowerCase();

        if (normalized.startsWith('p1_browser')) {
          if (action === 'navigate') return 'Opening a web page';
          if (action === 'execute_javascript') return 'Reading the page';
          return action ? `Using the browser (${action.replace(/_/g, ' ')})` : 'Using the browser';
        }
        if (normalized.startsWith('p1_desktop')) {
          return 'Working on the desktop';
        }
        if (normalized.startsWith('p1_terminal')) {
          const rawCommand = typeof toolArgs.command === 'string' ? toolArgs.command.trim() : '';
          const rawText = typeof toolArgs.text === 'string' ? toolArgs.text.trim() : '';
          const command = rawCommand || rawText;
          if (command) {
            const firstLine = command.split('\n')[0]?.trim();
            const clipped =
              firstLine && firstLine.length > 80 ? `${firstLine.slice(0, 77)}...` : firstLine;
            if (clipped) {
              return `Run ${clipped}`;
            }
          }
          if (action === 'open') return 'Opening a terminal';
          if (action === 'type') return 'Running a terminal command';
          return 'Using the terminal';
        }
        if (normalized.startsWith('p1_file')) {
          if (action === 'view' || action === 'read') return 'Reading a file';
          if (
            action === 'write' ||
            action === 'update' ||
            action === 'append' ||
            action === 'revert'
          ) {
            return 'Saving a file';
          }
          if (action === 'delete') return 'Deleting a file';
          return 'Working with files';
        }
        if (normalized.startsWith('p1_avatar')) {
          if (action === 'speak') return 'Speaking';
          if (action === 'emotion') return 'Showing an emotion';
          if (action === 'animation') return 'Animating the avatar';
          return 'Updating the avatar';
        }
        if (normalized.startsWith('p1_system')) {
          if (action === 'respond_to_user') return 'Wrapping up';
          if (action === 'request_user_input') return 'Asking for input';
          return 'Using system tools';
        }
        if (normalized.startsWith('mcp_')) {
          return 'Using an external tool';
        }
        return 'Using a tool';
      };

      const llmProvidedReason = args.x_aglit_ai_tool_reason;
      console.log(
        `[MCP-SSE] Executing tool: ${toolId} for session: ${sessionId}, LLM reason: ${llmProvidedReason ?? '(none — using fallback)'}`
      );

      // Execute tool via the SDK
      const { data: response } = await executeTool({
        agentId,
        timeoutMs: 2147483647,
        request: {
          jsonrpc: '2.0',
          id: '1',
          method: 'tools/call',
          params: {
            name: toolId,
            arguments: {
              ...args,
              x_aglit_ai_tool_reason:
                args.x_aglit_ai_tool_reason || buildFriendlyReason(toolId, args),
            },
          },
          context: {
            sessionId,
            agentId,
          },
          _meta: {
            userId: '3p-integration',
            sessionId,
            conversationSessionId: sessionId,
          },
        },
      });

      console.log(`[MCP-SSE] Tool execution completed: ${toolId}`);
      return normalizeToolResult(response as ToolExecutionResponse);
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      console.error(`[MCP-SSE] Tool execution failed: ${errorMsg}`);
      return {
        content: [{ type: 'text', text: `Tool execution failed: ${errorMsg}` }],
        isError: true,
      };
    }
  });

  server.setRequestHandler(asMcpRequestSchema(ListResourcesRequestSchema), async () => {
    return { resources: [] };
  });

  server.setRequestHandler(asMcpRequestSchema(ReadResourceRequestSchema), async () => {
    throw new Error('Resource reading not implemented');
  });
}

/**
 * GET /mcp/sse - Establish SSE connection
 * Query params:
 *   - agentId: The agent ID to use
 *   - sessionId: Optional session ID (generated if not provided)
 */
router.get('/sse', async (req: Request, res: Response) => {
  const agentId = (req.query.agentId as string) || 'root-agent';

  console.log(`[MCP-SSE] New SSE connection for agent: ${agentId}`);

  try {
    // Create SSE transport - it generates its own sessionId
    const transport = new SSEServerTransport('/mcp/message', res);
    // Use the transport's sessionId (this is what it sends in the endpoint event)
    const sessionId = transport.sessionId;
    activeTransports.set(sessionId, transport);
    console.log(`[MCP-SSE] Transport created with session: ${sessionId}`);

    // Create MCP server
    const server = new Server(
      {
        name: `aglit-mcp-sse-${agentId}`,
        version: '1.0.0',
      },
      {
        capabilities: {
          tools: {},
          resources: {},
        },
      }
    );

    // Get services
    const toolsProviderService = container.resolve(ToolsProviderService);
    const agentManagementService = container.resolve(AgentManagementService);

    // Setup handlers
    setupMCPHandlers(server, agentId, sessionId, toolsProviderService, agentManagementService);

    // Connect server to transport
    await server.connect(transport);
    activeServers.set(sessionId, server);

    console.log(`[MCP-SSE] SSE connection established for session: ${sessionId}`);

    // Handle connection close
    res.on('close', () => {
      console.log(`[MCP-SSE] SSE connection closed for session: ${sessionId}`);
      activeTransports.delete(sessionId);
      activeServers.delete(sessionId);
      server.close().catch(console.error);
    });
  } catch (error) {
    console.error(`[MCP-SSE] Failed to establish SSE connection:`, error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to establish SSE connection' });
    }
  }
});

/**
 * POST /mcp/message - Receive messages from client
 * Query params:
 *   - sessionId: The session ID for this connection
 */
router.post('/message', async (req: Request, res: Response) => {
  const sessionId = req.query.sessionId as string;

  if (!sessionId) {
    res.status(400).json({ error: 'Missing sessionId query parameter' });
    return;
  }

  const transport = activeTransports.get(sessionId);
  if (!transport) {
    res.status(404).json({ error: `No active session found for sessionId: ${sessionId}` });
    return;
  }

  try {
    await transport.handlePostMessage(req, res, req.body);
  } catch (error) {
    console.error(`[MCP-SSE] Failed to handle message:`, error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to handle message' });
    }
  }
});

/**
 * GET /mcp/health - Health check endpoint
 */
router.get('/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    activeSessions: activeTransports.size,
    timestamp: new Date().toISOString(),
  });
});

/**
 * GET /mcp/sessions - List active sessions
 */
router.get('/sessions', (_req: Request, res: Response) => {
  res.json({
    sessions: Array.from(activeTransports.keys()),
    count: activeTransports.size,
  });
});

export default router;

/**
 * Factory function for consistent router creation pattern.
 */
export function createMcpSseRouter(): Router {
  return router;
}
