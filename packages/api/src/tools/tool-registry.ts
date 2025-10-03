import { AgentToolContext, ExtendedJSONSchema, SetupConfig, SetupContext, SetupResult, SetupStatus } from '@aglit-ai/types';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { container, inject, injectable } from 'tsyringe';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { ChatService } from '../services/legacy/chat-service';
import { AgentBuilderProvider } from '../tools/providers/agent-builder/agent-builder-provider';
import { AppleProvider } from '../tools/providers/apple/apple-provider';
import { BrowserBuilderProvider } from '../tools/providers/browser-builder/browser-builder-provider';
import { BrowserProvider } from '../tools/providers/browser/browser-provider';
import { GitHubProvider } from '../tools/providers/github/github-provider';
import { GoogleProvider } from '../tools/providers/google/google-provider';
import { SystemToolsProvider3P } from '../tools/providers/system/system-tools-3p';
import { TerminalBuilderProvider } from '../tools/providers/terminal-builder/terminal-builder-provider';
import { TerminalProvider } from '../tools/providers/terminal/terminal-provider';
import { UserToolsProvider } from '../tools/providers/user-tools/user-tools-provider';
import { truncateToolOutput } from '../utils/tool-output-truncator';
import { OAuthManager } from './auth/oauth-manager';
import { resolveToolDirectory } from '../utils/tool-filesystem';

export interface Tool {
  id: string;
  name: string;
  description: string;
  shortDescription: string;
  categories: string[];
  providerId: string;
  inputSchema?: ExtendedJSONSchema;
  outputSchema?: ExtendedJSONSchema;
  requiresAuth?: boolean;
  maxTimeout?: number; // Maximum execution timeout in milliseconds
  defaultTimeout?: number; // Default execution timeout in milliseconds (fallback if maxTimeout not set)
  execute?: (parameters: any, context?: any) => Promise<any>;
  validateArgs?: (args: Record<string, any>) => void;
}

export interface ToolExecutionContext {
  sessionId?: string; // MCP session ID for tools that need session context
  agentId?: string; // The agent ID for context-specific tool execution
  toolContext?: AgentToolContext; // Tool-specific configuration overrides including security settings
  streamUpdate?: (type: string, data: any) => void;
  // Codex-specific properties
  selectedCodexAgent?: any; // Currently selected Codex agent configuration
  codexSessionConfig?: any; // Codex session configuration
}

export interface ToolExecutionParams {
  name: string;
  arguments: Record<string, any>;
  context: ToolExecutionContext;
}

// Import CallToolResult from the shared API types (which re-exports from MCP SDK)
import { CallToolResult } from '@aglit-ai/types';

export interface ToolProvider {
  name: string;
  requiresAuth: boolean;
  getTools(): Tool[];
  executeTool(toolName: string, args: Record<string, any>, userConnection?: any, context?: ToolExecutionContext): Promise<any>;

  // Setup methods for standardized tool configuration (optional - only implement if setup is needed)
  getSetupConfig?(): SetupConfig | undefined;
  checkSetupStatus?(context?: SetupContext): Promise<SetupStatus>;
  initiateSetup?(params?: Record<string, any>, context?: SetupContext): Promise<SetupResult>;
  completeSetup?(params: Record<string, any>, context?: SetupContext): Promise<SetupResult>;
  resetSetup?(context?: SetupContext): Promise<SetupResult>;
}

export interface ToolRegistryDependencies {
  oauthManager?: OAuthManager;
  chatService?: ChatService;
  agentManagementService?: any; // Import would be circular, use any for now
}


// Tool provider tokens for DI registration
export const TOOL_PROVIDERS = Symbol('TOOL_PROVIDERS');

@injectable()
export class ToolRegistry {
  private tools = new Map<string, Tool>();
  private providers: ToolProvider[] = [];
  private toolToProviderMap = new Map<string, ToolProvider>(); // Map tool ID to its provider
  private oauthManager?: OAuthManager;
  private chatService?: ChatService;
  private agentManagementService?: any;
  private toolsProviderService?: any; // ToolsProviderService for MCP tool execution
  private userToolsService?: any; // UserToolsService for custom tool execution
  private storageManager?: FileStorageManager;

  constructor(
    @inject('OAuthManager') oauthManager?: OAuthManager,
    @inject('ChatService') chatService?: ChatService,
    @inject('ToolsProviderService') toolsProviderService?: any,
    @inject('UserToolsService') userToolsService?: any,
    @inject('StorageManager') storageManager?: FileStorageManager,
    @inject('AgentManagementService') agentManagementService?: any
  ) {
    this.oauthManager = oauthManager;
    this.chatService = chatService;
    this.toolsProviderService = toolsProviderService;
    this.userToolsService = userToolsService;
    this.storageManager = storageManager;
    this.agentManagementService = agentManagementService;

    console.log('🔧 ToolRegistry initialized with DI');
  }

  // Explicit async initialization method that can be awaited
  async initialize(): Promise<void> {
    console.log('🔧 ToolRegistry starting provider initialization...');
    console.log(`🔍 [DEBUG] ToolRegistry state before init: ${this.tools.size} tools, ${this.providers.length} providers`);


    await this.initializeProviders();
    console.log(`🔍 [DEBUG] ToolRegistry state after init: ${this.tools.size} tools, ${this.providers.length} providers`);
    console.log('✅ ToolRegistry initialization complete');
  }

  // Alternative constructor for manual initialization (backward compatibility)
  static createWithDependencies(dependencies: ToolRegistryDependencies): ToolRegistry {
    const registry = new ToolRegistry();
    registry.oauthManager = dependencies.oauthManager;
    registry.chatService = dependencies.chatService;
    registry.agentManagementService = dependencies.agentManagementService;

    // Re-initialize providers with correct dependencies
    registry.initializeProviders();

    return registry;
  }

  private async initializeProviders(): Promise<void> {
    try {
      console.log('🔍 Initializing tool providers with static imports...');

      // Use static imports instead of dynamic imports
      const providerClasses = [
        BrowserProvider,
        GoogleProvider,
        GitHubProvider,
        AppleProvider,
        TerminalProvider,
        AgentBuilderProvider,
        BrowserBuilderProvider,
        TerminalBuilderProvider,
        SystemToolsProvider3P,
        UserToolsProvider,
      ];

      // Register each provider with the DI container and tool registry
      for (const ProviderClass of providerClasses) {
        try {
          console.log(`🔧 [ToolRegistry] Attempting to resolve provider: ${ProviderClass.name}`);
          const providerInstance = container.resolve(ProviderClass as any) as ToolProvider;
          console.log(`🔧 [ToolRegistry] Successfully resolved provider: ${providerInstance.name}`);
          const toolsCount = providerInstance.getTools().length;
          console.log(`🔍 [DEBUG] Provider ${providerInstance.name} reports ${toolsCount} tools`);
          await this.registerProvider(providerInstance);
          console.log(`✅ Registered provider: ${providerInstance.name} with ${toolsCount} tools`);
        } catch (error) {
          console.error(`❌ Failed to register provider ${ProviderClass.name}:`, error);
          console.error(`❌ Error stack:`, (error as any)?.stack || 'No stack trace');
        }
      }

      console.log(`✅ Provider initialization complete: ${this.providers.length} providers registered`);
    } catch (error) {
      console.error('❌ Failed to initialize providers:', error);
    }
  }

  private getUserConnection(userId: string, providerId: string) {
    return this.oauthManager?.getConnection(userId, providerId);
  }

  // Registry methods
  registerTool(tool: Tool): void {
    this.tools.set(tool.id, tool);
    console.log(`🔧 Registered tool: ${tool.id} (${tool.categories?.join(', ') || 'No categories'})`);
  }

  getTool(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  getAllTools(): Tool[] {
    return Array.from(this.tools.values());
  }

  getToolsByCategory(category: string): Tool[] {
    return this.getAllTools().filter(tool => tool.categories?.includes(category));
  }


  async registerProvider(provider: ToolProvider): Promise<void> {
    console.log(`🔧 [registerProvider] Starting registration for provider: ${provider.name}`);

    this.providers.push(provider);
    console.log(`🔧 [registerProvider] Provider added to list. Total providers: ${this.providers.length}`);

    // Register all tools from the provider
    console.log(`🔧 [registerProvider] Getting tools from provider: ${provider.name}`);
    const tools = provider.getTools();
    console.log(`🔧 [registerProvider] Provider returned ${tools.length} tools`);

    for (const tool of tools) {
      // Validate that tool has categories
      if (!tool.categories || tool.categories.length === 0) {
        console.warn(`Warning: Tool '${tool.id || tool.name}' from provider '${provider.name}' is missing categories. This may affect filtering.`);
      }

      // Use tool as-is without schema enhancement

      // Create a tool with execute method that delegates to the provider
      // Map ExtendedTool fields to Tool fields for compatibility
      const toolWithExecute: Tool = {
        ...tool,
        id: (tool as any).id || (tool as any).name, // Handle both ExtendedTool (id) and Tool (name) interfaces
        name: (tool as any).name || (tool as any).id, // Use name if available, fallback to id
        execute: async (parameters: any, context?: any) => {

          // Apply fixed inputs if available in context
          let finalParameters = parameters;
          if (context?.toolContext?.fixedInputs) {
            // Fixed inputs take precedence over provided parameters
            finalParameters = {
              ...parameters,
              ...context.toolContext.fixedInputs
            };

            console.log(`🔒 [PROVIDER] Applied fixed inputs for ${(tool as any).id || (tool as any).name}:`, {
              originalParams: parameters,
              fixedInputs: context.toolContext.fixedInputs,
              finalParams: finalParameters
            });
          }

          // Inject agent's browser/terminal profile settings if available
          if (context?.agentId && this.agentManagementService) {
            try {
              const agent = await this.agentManagementService.getAgent(context.agentId);
              if (agent?.security) {
                // Inject browserProfileId if agent has one configured and not already provided
                if (agent.security.browserProfileId && !finalParameters.browserProfileId) {
                  finalParameters = {
                    ...finalParameters,
                    browserProfileId: agent.security.browserProfileId
                  };
                  console.log(`🔐 [PROVIDER] Injected browserProfileId for agent ${context.agentId}: ${agent.security.browserProfileId}`);
                }

                // Inject terminalProfileId if agent has one configured and not already provided
                if (agent.security.terminalProfileId && !finalParameters.terminalProfileId) {
                  finalParameters = {
                    ...finalParameters,
                    terminalProfileId: agent.security.terminalProfileId
                  };
                  console.log(`🔐 [PROVIDER] Injected terminalProfileId for agent ${context.agentId}: ${agent.security.terminalProfileId}`);
                }
              }
            } catch (error) {
              console.warn(`⚠️ [PROVIDER] Failed to inject agent profile settings: ${error}`);
            }
          }

          // Validate arguments using the tool's validation method
          if (tool.validateArgs) {
            try {
              tool.validateArgs(finalParameters);
            } catch (error) {
              throw new Error(`Tool argument validation failed: ${error instanceof Error ? error.message : String(error)}`);
            }
          }

          // Get tool name
          const toolName = (tool as any).id || (tool as any).name;

          // Get the user connection for this provider (will be null without userId)
          const userConnection = null;

          // Execute tool with context - no parameter enhancement needed
          return await provider.executeTool(toolName, finalParameters, userConnection, context);
        }
      };

      this.registerTool(toolWithExecute);
      this.toolToProviderMap.set(toolWithExecute.id, provider);
    }

    console.log(`🔧 Registered provider: ${provider.name} with ${tools.length} tools`);
  }

  getProviders(): ToolProvider[] {
    return this.providers;
  }

  /**
   * Get the provider that registered a specific tool
   */
  getProviderForTool(toolId: string): ToolProvider | undefined {
    return this.toolToProviderMap.get(toolId);
  }

  /**
   * Get OAuth provider ID for a tool based on its provider
   */
  getOAuthProviderIdForTool(toolId: string): string | undefined {
    const provider = this.getProviderForTool(toolId);
    if (!provider) return undefined;

    // Map provider names to OAuth provider IDs
    const providerNameToOAuthId: Record<string, string> = {
      'Google Workspace': 'google',
      'Google Tools': 'google'
    };

    return providerNameToOAuthId[provider.name];
  }

  /**
   * Get context optimization stats
   */
  getContextStats(): any {
    // Since variables are now stored per-chat, return empty stats for now
    return { variables: 0, vectorSets: 0, totalCharsSaved: 0 };
  }

  /**
   * Format tool response for consistent MCP format
   * Ensures both frontend and Claude Desktop get the same structured response
   */
  private formatMCPResponse(result: any): CallToolResult {
    // If the result is already in proper MCP format, return as-is
    if (result && result.content && Array.isArray(result.content)) {
      return result;
    }

    // Convert various response formats to MCP format
    let textContent = '';
    let isError = false;

    if (typeof result === 'string') {
      textContent = result;
    } else if (result && typeof result === 'object') {
      if (result.isError) {
        isError = true;
      }

      // Extract text from various possible formats
      if (result.text) {
        textContent = result.text;
      } else if (result.message) {
        textContent = result.message;
      } else if (result.result) {
        textContent = typeof result.result === 'string' ? result.result : JSON.stringify(result.result, null, 2);
      } else {
        // Fallback to JSON representation
        textContent = JSON.stringify(result, null, 2);
      }
    } else {
      textContent = String(result || 'No content');
    }

    return {
      content: [
        {
          type: 'text',
          text: textContent,
          mimeType: 'text/markdown'
        }
      ],
      isError,
      // Preserve any existing metadata
      ...(result && typeof result === 'object' && result._meta ? { _meta: result._meta } : {}),
      ...(result && typeof result === 'object' && result.updatedContext ? { updatedContext: result.updatedContext } : {})
    };
  }



  // Main tool execution method - unified interface for all tool execution
  async executeTool(params: ToolExecutionParams): Promise<CallToolResult> {
    const tool = this.getTool(params.name);
    if (!tool) {
      // Check if this is an MCP tool
      if (this.toolsProviderService) {
        try {
          const mcpTools = await this.toolsProviderService.getAllProviderTools();
          const mcpTool = mcpTools.find((t: any) => t.id === params.name || t.name === params.name);

          if (mcpTool) {
            // Execute MCP tool via ToolsProviderService
            console.log(`🔧 [ToolRegistry] Routing ${params.name} to MCP provider: ${mcpTool.providerId}`);
            let result = await this.toolsProviderService.executeProviderTool(mcpTool.providerId, params.name, params.arguments);

            // Apply output truncation if StorageManager is available
            if (this.storageManager && params.context.agentId) {
              const sessionId = params.context.sessionId || 'default-session';
              result = await truncateToolOutput(result, {
                agentId: params.context.agentId,
                sessionId,
                toolName: params.name,
                arguments: params.arguments,
                context: params.context,
                storageManager: this.storageManager
              });
            }

            return result;
          }
        } catch (mcpError) {
          console.error(`❌ [ToolRegistry] MCP tool lookup error:`, mcpError);
        }
      }

      // Check if this is a custom tool
      try {
        // Dynamically resolve UserToolsService to avoid circular dependency
        const UserToolsService = container.resolve<any>('UserToolsService');
        const customTool = await UserToolsService.getCustomTool('default-user', params.name);

        if (customTool) {
          console.log(`🔧 [ToolRegistry] Found custom tool: ${params.name}`);

          // Execute custom tool based on type
          if (customTool.tool.type === 'code' && customTool.tool.body?.kind === 'code') {
            const codeBody = customTool.tool.body as any;
            const scriptPathRaw = (codeBody.filePath || '').trim();

            if (!scriptPathRaw) {
              return {
                content: [{
                  type: 'text',
                  text: `Custom tool "${customTool.tool.name}" is missing its implementation file path.`,
                  mimeType: 'text/markdown'
                }],
                isError: true
              };
            }

            const storageRoot = this.storageManager?.userDataPath || path.join(os.homedir(), '.aglit-ai');
            const resolvedDirectory = resolveToolDirectory(customTool.id, params.context?.sessionId);
            const toolDirectory = resolvedDirectory || path.join(storageRoot, 'tools', customTool.id);

            if (!fs.existsSync(toolDirectory) || !fs.statSync(toolDirectory).isDirectory()) {
              console.warn(`⚠️ [ToolRegistry] Code custom tool directory not found: ${toolDirectory}`);
              return {
                content: [{
                  type: 'text',
                  text: `Custom tool "${customTool.tool.name}" is missing its directory at ${toolDirectory}. Please ensure the tool is installed correctly.`,
                  mimeType: 'text/markdown'
                }],
                isError: true
              };
            }

            const normalizedToolDir = path.normalize(toolDirectory);
            const candidatePath = path.normalize(
              path.isAbsolute(scriptPathRaw)
                ? scriptPathRaw
                : path.join(normalizedToolDir, scriptPathRaw),
            );

            const isWithinToolDir =
              candidatePath === normalizedToolDir || candidatePath.startsWith(`${normalizedToolDir}${path.sep}`);

            if (!isWithinToolDir) {
              return {
                content: [{
                  type: 'text',
                  text: `Implementation file for "${customTool.tool.name}" must live inside its tool directory. Received path: ${scriptPathRaw}`,
                  mimeType: 'text/markdown'
                }],
                isError: true
              };
            }

            if (!fs.existsSync(candidatePath) || !fs.statSync(candidatePath).isFile()) {
              return {
                content: [{
                  type: 'text',
                  text: `Implementation file not found for "${customTool.tool.name}": ${path.relative(normalizedToolDir, candidatePath)}`,
                  mimeType: 'text/markdown'
                }],
                isError: true
              };
            }

            // Note: File paths from path.relative are safe and don't need sanitization
            // They cannot contain newlines or control characters
            const escapeArg = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
            const relativeScriptPath = path.relative(normalizedToolDir, candidatePath) || path.basename(candidatePath);
            const normalizedRelativePath = relativeScriptPath.split(path.sep).join(path.posix.sep);

            const inferredLanguage = (codeBody.language || path.extname(candidatePath).replace('.', '')).toLowerCase();
            let shellCommand = '';

            switch (inferredLanguage) {
              case 'bash':
              case 'shell':
              case 'sh':
                shellCommand = `bash ${escapeArg(normalizedRelativePath)}`;
                break;
              case 'python':
              case 'python3':
              case 'py':
                shellCommand = `python3 ${escapeArg(normalizedRelativePath)}`;
                break;
              case 'node':
              case 'javascript':
              case 'js':
                shellCommand = `node ${escapeArg(normalizedRelativePath)}`;
                break;
              case 'typescript':
              case 'ts':
                shellCommand = `npx ts-node ${escapeArg(normalizedRelativePath)}`;
                break;
              default:
                const defaultTarget = normalizedRelativePath.startsWith('.')
                  ? normalizedRelativePath
                  : `./${normalizedRelativePath}`;
                shellCommand = escapeArg(defaultTarget);
                break;
            }

            if (params.arguments && Object.keys(params.arguments).length > 0) {
              const cliArgs = this.convertJsonToCliArgs(params.arguments);
              if (cliArgs) {
                shellCommand = `${shellCommand} ${cliArgs}`;
                console.log(`🔧 [ToolRegistry] Appended CLI args for ${customTool.tool.name}: ${cliArgs}`);
              }
            }

            const environmentVariables: Record<string, string> = {
              CUSTOM_TOOL_ID: customTool.id,
              CUSTOM_TOOL_TYPE: 'code',
              CUSTOM_TOOL_DIR: normalizedToolDir,
              CUSTOM_TOOL_SCRIPT: relativeScriptPath,
              CUSTOM_TOOL_LANGUAGE: inferredLanguage,
            };

            const executionResult = await this.runCustomToolCommand(shellCommand, params, {
              workingDirectory: normalizedToolDir,
              environmentVariables
            });

            console.log(`✅ [ToolRegistry] Custom tool executed successfully: ${params.name}`);
            return executionResult;
          } else if (customTool.tool.type === 'browser') {
            const browserBody = customTool.tool.body as any;

            const storageRoot = this.storageManager?.userDataPath || path.join(os.homedir(), '.aglit-ai');
            const resolvedDirectory = resolveToolDirectory(customTool.id, params.context?.sessionId);
            const toolDirectory = resolvedDirectory || path.join(storageRoot, 'tools', customTool.id);

            if (!fs.existsSync(toolDirectory)) {
              console.warn(`⚠️ [ToolRegistry] Browser custom tool directory not found: ${toolDirectory}`);
              return {
                content: [{
                  type: 'text',
                  text: `Browser custom tool "${customTool.tool.name}" is missing its directory at ${toolDirectory}. Please ensure the tool is installed correctly.`,
                  mimeType: 'text/markdown'
                }],
                isError: true
              };
            }

            const resolvedWorkflowPath = typeof browserBody?.workflow === 'string'
              ? (path.isAbsolute(browserBody.workflow)
                ? browserBody.workflow
                : path.join(toolDirectory, browserBody.workflow))
              : undefined;

            const candidateScripts = [
              resolvedWorkflowPath,
              path.join(toolDirectory, 'main.js'),
              path.join(toolDirectory, 'main.mjs'),
              path.join(toolDirectory, 'main.ts'),
              path.join(toolDirectory, 'main.sh'),
              path.join(toolDirectory, 'main.actions')
            ].filter((candidate): candidate is string => Boolean(candidate));

            const entryScript = candidateScripts.find(candidate => fs.existsSync(candidate));

            if (!entryScript) {
              console.warn(`⚠️ [ToolRegistry] No entry script found for browser custom tool ${customTool.tool.name}`);
              return {
                content: [{
                  type: 'text',
                  text: `Browser custom tool "${customTool.tool.name}" is missing an entry script. Expected one of: ${candidateScripts.map(script => `\`${path.relative(toolDirectory, script)}\``).join(', ')}.`,
                  mimeType: 'text/markdown'
                }],
                isError: true
              };
            }

            if (entryScript.endsWith('.actions')) {
              return {
                content: [{
                  type: 'text',
                  text: `Browser custom tool "${customTool.tool.name}" defines its flow in \`main.actions\`. Replay these declarative steps with the browser automation toolkit, using history[index].output.* to chain results.`,
                  mimeType: 'text/markdown'
                }],
                isError: false
              };
            }

            const inputArgs = params.arguments || {};
            const urlArgument = typeof inputArgs.url === 'string' && inputArgs.url.trim().length > 0
              ? inputArgs.url.trim()
              : (typeof browserBody?.startUrl === 'string' ? browserBody.startUrl : undefined);

            if (!urlArgument) {
              return {
                content: [{
                  type: 'text',
                  text: `Browser custom tool "${customTool.tool.name}" requires a 'url' argument or a startUrl defined in the tool configuration.`,
                  mimeType: 'text/markdown'
                }],
                isError: true
              };
            }

            // Note: entryScript path is safe (from fs.existsSync check)
            // URL and other args need sanitization
            const escapeArgPath = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;

            let command = '';
            if (entryScript.endsWith('.sh')) {
              command = `bash ${escapeArgPath(entryScript)}`;
            } else if (entryScript.endsWith('.ts')) {
              command = `npx ts-node ${escapeArgPath(entryScript)}`;
            } else {
              command = `node ${escapeArgPath(entryScript)}`;
            }

            const argsWithoutUrl = { ...inputArgs };
            delete argsWithoutUrl.url;

            // Sanitize URL argument (user-provided, needs protection)
            const positionalArgs: string[] = [this.escapeShellArg(urlArgument)];
            const namedArgs: string[] = [];

            for (const [key, value] of Object.entries(argsWithoutUrl)) {
              if (value === undefined || value === null) {
                continue;
              }

              // Validate key name
              if (!this.isValidParamKey(key)) {
                console.warn(`⚠️ [ToolRegistry] Skipping invalid parameter key in browser tool: ${key}`);
                continue;
              }

              if (typeof value === 'boolean') {
                if (value) {
                  namedArgs.push(`--${key}`);
                }
                continue;
              }

              const serialized = Array.isArray(value) || typeof value === 'object'
                ? JSON.stringify(value)
                : String(value);

              namedArgs.push(`--${key} ${this.escapeShellArg(serialized)}`);
            }

            const fullCommand = [command, ...positionalArgs, ...namedArgs].join(' ');

            const environmentVariables: Record<string, string> = {
              CUSTOM_TOOL_ID: customTool.id,
              CUSTOM_TOOL_TYPE: 'browser',
              CUSTOM_TOOL_DIR: toolDirectory,
              CUSTOM_TOOL_URL: urlArgument,
              CUSTOM_TOOL_ARGUMENTS_JSON: JSON.stringify(params.arguments || {})
            };

            if (resolvedWorkflowPath && fs.existsSync(resolvedWorkflowPath)) {
              environmentVariables.CUSTOM_TOOL_WORKFLOW_PATH = resolvedWorkflowPath;
            }

            if (browserBody?.replayMode) {
              environmentVariables.CUSTOM_TOOL_REPLAY_MODE = String(browserBody.replayMode);
            }

            const executionResult = await this.runCustomToolCommand(fullCommand, params, {
              workingDirectory: toolDirectory,
              environmentVariables
            });

            console.log(`✅ [ToolRegistry] Browser custom tool executed: ${customTool.tool.name}`);
            return executionResult;
          } else {
            return {
              content: [{
                type: 'text',
                text: `Unknown custom tool type: ${customTool.tool.type}`,
                mimeType: 'text/markdown'
              }],
              isError: true
            };
          }
        }
      } catch (customToolError) {
        console.error(`❌ [ToolRegistry] Custom tool lookup error:`, customToolError);
      }

      return {
        content: [{ type: 'text', text: `Tool '${params.name}' not found`, mimeType: 'text/markdown' }],
        isError: true
      };
    }

    if (!tool.execute) {
      return {
        content: [{ type: 'text', text: `Tool '${params.name}' does not have an execute method`, mimeType: 'text/markdown' }],
        isError: true
      };
    }

    try {
      // Get tool context from agent configuration
      let toolContext: AgentToolContext | undefined;
      if (params.context.agentId && this.agentManagementService) {
        try {
          const agentConfig = await this.agentManagementService.getAgent(params.context.agentId);
          if (agentConfig?.toolIdToAgentSpecificToolContext) {
            toolContext = agentConfig.toolIdToAgentSpecificToolContext[params.name];
          }
        } catch (error) {
          console.warn(`⚠️ [TOOL REGISTRY] Failed to get agent config for ${params.context.agentId}:`, error);
        }
      }

      // Universal 30-second timeout for all tool executions
      const UNIVERSAL_TIMEOUT_MS = 30000;

      // Create a timeout promise
      const timeoutPromise = new Promise<CallToolResult>((_, reject) => {
        setTimeout(() => {
          reject(new Error(`Tool '${params.name}' exceeded universal timeout of ${UNIVERSAL_TIMEOUT_MS}ms`));
        }, UNIVERSAL_TIMEOUT_MS);
      });

      // Merge fixed inputs with provided arguments
      let finalArguments = params.arguments;
      if (toolContext?.fixedInputs) {
        // Fixed inputs take precedence over provided arguments
        finalArguments = {
          ...params.arguments,
          ...toolContext.fixedInputs
        };

        console.log(`🔒 [TOOL REGISTRY] Applied fixed inputs for ${params.name}:`, {
          originalArgs: params.arguments,
          fixedInputs: toolContext.fixedInputs,
          finalArgs: finalArguments
        });
      }

      // Race the tool execution against the timeout
      const executionPromise = tool.execute(finalArguments, {
        ...params.context,
        toolContext
      });

      let result = await Promise.race([executionPromise, timeoutPromise]);

      // Apply output truncation if StorageManager is available
      if (this.storageManager && params.context.agentId) {
        // Generate session ID if not provided
        const sessionId = params.context.sessionId || 'default-session';

        result = await truncateToolOutput(result, {
          agentId: params.context.agentId,
          sessionId,
          toolName: params.name,
          arguments: finalArguments,
          context: params.context,
          storageManager: this.storageManager
        });
      }

      return this.formatMCPResponse(result);
    } catch (error: any) {
      console.error(`❌ Tool ${params.name} execution failed:`, error);

      // Handle timeout errors specially
      if (error.message && error.message.includes('exceeded universal timeout')) {
        return {
          content: [{ type: 'text', text: `Tool '${params.name}' timed out after 30 seconds`, mimeType: 'text/markdown' }],
          isError: true,
          _meta: {
            error: 'TIMEOUT',
            timeoutMs: 30000,
            toolName: params.name
          }
        };
      }

      // Handle OAuth/scope errors specially
      if (error.message === 'SCOPE_REQUIRED' && error.scopeError) {
        return {
          content: [{ type: 'text', text: `Authentication required: ${error.scopeError.message}`, mimeType: 'text/markdown' }],
          isError: true,
          _meta: {
            error: 'SCOPE_REQUIRED',
            requiredScope: error.scopeError.requiredScope,
            providerId: error.scopeError.providerId,
            authUrl: error.scopeError.authUrl,
            fixTool: {
              type: 'restart_auth',
              providerId: error.scopeError.providerId,
              message: 'Click to authenticate with your account'
            }
          }
        };
      }

      return this.formatMCPResponse({
        content: [{ type: 'text', text: `Tool execution failed: ${String(error)}`, mimeType: 'text/markdown' }],
        isError: true
      });
    }
  }


  gettoolIds(): string[] {
    return Array.from(this.tools.keys());
  }

  getToolCount(): number {
    return this.tools.size;
  }

  // Convenience methods for backward compatibility
  toPrompt(): string {
    const toolsByCategory = new Map<string, Tool[]>();

    // Group tools by category
    this.getAllTools().forEach(tool => {
      const primaryCategory = tool.categories?.[0] || 'Uncategorized';
      if (!toolsByCategory.has(primaryCategory)) {
        toolsByCategory.set(primaryCategory, []);
      }
      toolsByCategory.get(primaryCategory)!.push(tool);
    });

    // Build prompt string
    let prompt = 'Available tools:\n\n';
    for (const [category, tools] of toolsByCategory) {
      prompt += `${category.toUpperCase()} TOOLS:\n`;
      tools.forEach(tool => {
        prompt += `- ${tool.id}: ${tool.description}\n`;
        if (tool.inputSchema && tool.inputSchema.properties) {
          const params = Object.entries(tool.inputSchema.properties).map(([name, prop]: [string, any]) => {
            const isRequired = tool.inputSchema?.required?.includes(name);
            const description = prop.description ? ` - ${prop.description}` : '';
            return `${name} (${prop.type})${isRequired ? '' : '?'}${description}`;
          });
          if (params.length > 0) {
            prompt += `  Parameters:\n${params.map(p => `    • ${p}`).join('\n')}\n`;
          }
        }
        if (tool.outputSchema && tool.outputSchema.properties) {
          const outputFields = Object.entries(tool.outputSchema.properties).map(([name, prop]: [string, any]) => {
            const description = prop.description ? ` - ${prop.description}` : '';
            return `${name} (${prop.type})${description}`;
          });
          if (outputFields.length > 0) {
            prompt += `  Returns:\n${outputFields.map(f => `    • ${f}`).join('\n')}\n`;
          }
        }
      });
      prompt += '\n';
    }
    return prompt;
  }

  getToolPrompt(): string {
    return this.toPrompt();
  }

  private normalizeWorkingDirectory(target?: string): string | undefined {
    if (!target) {
      return undefined;
    }

    const trimmed = target.trim();
    if (!trimmed) {
      return undefined;
    }

    const expanded = trimmed.replace(/^~(?=$|\/)/, os.homedir());
    if (path.isAbsolute(expanded)) {
      return path.resolve(expanded);
    }

    return path.resolve(process.cwd(), expanded);
  }

  private async runCustomToolCommand(
    command: string,
    params: ToolExecutionParams,
    options: {
      workingDirectory?: string;
      environmentVariables?: Record<string, string>;
      enableNetworking?: boolean;
    } = {}
  ): Promise<CallToolResult> {
    try {
      let terminalProfileId: string | undefined;
      let agentStartDirectory: string | undefined;
      if (params.context?.agentId) {
        try {
          const agentManagementService = container.resolve<any>('AgentManagementService');
          const agentConfig = await agentManagementService.getAgent(params.context.agentId);
          terminalProfileId = agentConfig?.securityConfig?.terminalProfileId;
          agentStartDirectory = agentConfig?.startDirectory;

          if (terminalProfileId) {
            console.log(`🔧 [ToolRegistry] Using terminal profile ${terminalProfileId} for agent ${params.context.agentId}`);
          }
        } catch (agentError) {
          console.warn(`⚠️ [ToolRegistry] Could not resolve agent configuration:`, agentError);
        }
      }

      const TerminalService = container.resolve<any>('TerminalService');
      const TerminalProfileService = container.resolve<any>('TerminalProfileService');

      const sanitizedEnv: Record<string, string> = {};
      if (options.environmentVariables) {
        for (const [key, value] of Object.entries(options.environmentVariables)) {
          if (value !== undefined && value !== null) {
            sanitizedEnv[key] = String(value);
          }
        }
      }

      const normalizedRequestedWorkingDirectory = this.normalizeWorkingDirectory(options.workingDirectory);
      const normalizedAgentStartDirectory = this.normalizeWorkingDirectory(agentStartDirectory);
      const baseWorkingDirectory = normalizedRequestedWorkingDirectory
        || normalizedAgentStartDirectory
        || process.cwd();

      let executionOptions: any = {
        workingDirectory: baseWorkingDirectory,
        allowedCommands: ['*'],
        executionMode: 'unrestricted' as const,
        enableNetworking: options.enableNetworking ?? true,
        environmentVariables: sanitizedEnv
      };

      if (terminalProfileId) {
        try {
          const profile = await TerminalProfileService.getProfile(terminalProfileId);
          if (profile) {
            const securitySettings = profile.settings?.securitySettings || profile.settings?.sandbox;
            executionOptions = {
              ...executionOptions,
              workingDirectory: securitySettings?.workingDirectory || executionOptions.workingDirectory,
              allowedDirectories: securitySettings?.allowedDirectories,
              allowedCommands: securitySettings?.allowedCommands?.length
                ? securitySettings.allowedCommands
                : executionOptions.allowedCommands,
              enableNetworking: true,
              environmentVariables: {
                ...(securitySettings?.environmentVariables || {}),
                ...(profile.settings?.environmentVariables || {}),
                ...executionOptions.environmentVariables
              }
            };
          }
        } catch (profileError) {
          console.warn(`⚠️ [ToolRegistry] Failed to load terminal profile ${terminalProfileId}:`, profileError);
        }
      }

      const result = await TerminalService.executeCommand(command, executionOptions);

      let toolResult: CallToolResult = {
        content: [{
          type: 'text',
          text: result.output || result.error || 'Command executed with no output',
          mimeType: 'text/plain'
        }],
        isError: result.exitCode !== 0,
        _meta: {
          exitCode: result.exitCode,
          durationMs: result.duration,
          workingDirectory: executionOptions.workingDirectory,
          command
        }
      };

      if (this.storageManager && params.context.agentId) {
        const sessionId = params.context.sessionId || 'default-session';
        toolResult = await truncateToolOutput(toolResult, {
          agentId: params.context.agentId,
          sessionId,
          toolName: params.name,
          arguments: params.arguments,
          context: params.context,
          storageManager: this.storageManager
        });
      }

      return toolResult;
    } catch (error) {
      console.error(`❌ [ToolRegistry] Custom tool command failed (${params.name}):`, error);
      return {
        content: [{
          type: 'text',
          text: `Failed to execute custom tool command: ${error instanceof Error ? error.message : String(error)}`,
          mimeType: 'text/markdown'
        }],
        isError: true
      };
    }
  }

  /**
   * Sanitize a string value for safe CLI usage
   * - Replaces newlines with spaces to prevent command injection
   * - Removes null bytes and other control characters
   * - Enforces reasonable length limits
   */
  private sanitizeCliValue(value: string): string {
    // Maximum length for a single argument (64KB)
    const MAX_ARG_LENGTH = 65536;

    // Remove null bytes (can cause command truncation)
    let sanitized = value.replace(/\0/g, '');

    // Replace newlines and carriage returns with spaces
    // This prevents multi-line injection attacks
    sanitized = sanitized.replace(/[\r\n]+/g, ' ');

    // Remove other control characters (except tab which is generally safe)
    sanitized = sanitized.replace(/[\x00-\x08\x0B-\x0C\x0E-\x1F\x7F]/g, '');

    // Enforce length limit
    if (sanitized.length > MAX_ARG_LENGTH) {
      console.warn(`⚠️ [ToolRegistry] Argument truncated from ${sanitized.length} to ${MAX_ARG_LENGTH} characters`);
      sanitized = sanitized.substring(0, MAX_ARG_LENGTH);
    }

    return sanitized;
  }

  /**
   * Escape a string for safe use in shell commands
   * Uses single quotes which are safest in bash (everything is literal except single quotes)
   */
  private escapeShellArg(value: string): string {
    // Sanitize first
    const sanitized = this.sanitizeCliValue(value);

    // Escape single quotes by ending the quote, adding an escaped quote, and starting a new quote
    // This is the standard bash technique: 'can'\''t' becomes can't
    const escaped = sanitized.replace(/'/g, "'\\''");

    return `'${escaped}'`;
  }

  /**
   * Validate parameter key names to prevent injection
   */
  private isValidParamKey(key: string): boolean {
    // Only allow alphanumeric, underscore, and hyphen
    // Must start with a letter
    return /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(key);
  }

  /**
   * Convert JSON arguments to CLI arguments for bash/shell scripts
   * Converts {cuisine: "italian", sort: "rating"} to "italian --sort rating"
   * Uses proper shell escaping and sanitization for security
   */
  private convertJsonToCliArgs(args: Record<string, any>): string {
    const cliParts: string[] = [];

    for (const [key, value] of Object.entries(args)) {
      if (value === null || value === undefined) {
        continue;
      }

      // Validate key name to prevent injection
      if (!this.isValidParamKey(key)) {
        console.warn(`⚠️ [ToolRegistry] Skipping invalid parameter key: ${key}`);
        continue;
      }

      // Handle different value types
      if (typeof value === 'boolean') {
        // Boolean flags: --flag (if true) or omit (if false)
        if (value === true) {
          cliParts.push(`--${key}`);
        }
      } else if (typeof value === 'string') {
        // Use secure escaping with sanitization
        const escaped = this.escapeShellArg(value);

        // First positional argument without flag (common pattern)
        if (cliParts.length === 0 && !key.startsWith('_')) {
          cliParts.push(escaped);
        } else {
          // Named arguments: --key 'value'
          cliParts.push(`--${key} ${escaped}`);
        }
      } else if (typeof value === 'number') {
        // Numbers are safe to use directly
        if (Number.isFinite(value)) {
          cliParts.push(`--${key} ${value}`);
        } else {
          console.warn(`⚠️ [ToolRegistry] Skipping non-finite number for key: ${key}`);
        }
      } else if (Array.isArray(value)) {
        // Arrays: convert each element and escape
        const sanitizedArray = value
          .map(v => this.sanitizeCliValue(String(v)))
          .join(',');
        const escaped = this.escapeShellArg(sanitizedArray);
        cliParts.push(`--${key} ${escaped}`);
      } else if (typeof value === 'object') {
        // Objects: convert to JSON string with proper escaping
        const jsonStr = JSON.stringify(value);
        const escaped = this.escapeShellArg(jsonStr);
        cliParts.push(`--${key} ${escaped}`);
      }
    }

    return cliParts.join(' ');
  }
}
