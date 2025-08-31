import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { 
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { generateText } from 'ai';
import { openai } from '@ai-sdk/openai';
import { anthropic } from '@ai-sdk/anthropic';

import { OAuthManager } from './auth/oauth-manager.js';
import { ToolRegistry } from './tools/tool-registry.js';
import { GoogleAuthProvider } from './providers/google-auth.js';
import { MicrosoftAuthProvider } from './providers/microsoft-auth.js';
import { GoogleToolsProvider } from './tools/google-tools.js';
import { MicrosoftToolsProvider } from './tools/microsoft-tools.js';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';

export class CompletionServer {
  private server: Server;
  private oauthManager: OAuthManager;
  private toolRegistry: ToolRegistry;

  private expressApp: express.Application;
  private httpServer: any;
  private agentTools: Map<string, string[]> = new Map();
  private agentContexts: Map<string, Record<string, string>> = new Map();

  constructor(
    private config: {
      google?: {
        clientId: string;
        clientSecret: string;
        redirectUri: string;
      };
      microsoft?: {
        clientId: string;
        clientSecret: string;
        redirectUri: string;
        tenantId?: string;
      };
      serverPort?: number;
      serverHost?: string;
    }
  ) {
    this.oauthManager = new OAuthManager();
    this.toolRegistry = new ToolRegistry(this.oauthManager);

    this.expressApp = express();
    
    this.server = new Server(
      {
        name: 'completion-server',
        version: '2.0.0',
        description: 'AI Completion Server with Tool Integration for Enterprise Desktop'
      },
      {
        capabilities: {
          tools: {},
          resources: {}
        }
      }
    );

    this.setupExpress();
    this.setupMCPHandlers();
    this.initializeProviders();
  }

  private setupExpress(): void {
    this.expressApp.use(helmet({
      contentSecurityPolicy: false
    }));
    this.expressApp.use(cors({
      origin: ['http://localhost:5173', 'http://localhost:3000'],
      credentials: true
    }));
    this.expressApp.use(express.json());
    this.expressApp.use(express.urlencoded({ extended: true }));

    // OAuth routes
    this.expressApp.get('/auth/:provider', this.handleAuthStart.bind(this));
    this.expressApp.get('/auth/:provider/callback', this.handleAuthCallback.bind(this));
    this.expressApp.get('/auth/connections/:userId', this.handleGetConnections.bind(this));
    this.expressApp.delete('/auth/connections/:userId/:provider', this.handleRevokeConnection.bind(this));
    
    // Tool discovery routes
    this.expressApp.get('/tools', this.handleListTools.bind(this));
    this.expressApp.get('/mcp/agents/:agentId', (req, res) => {
      (req as any).query = { ...(req as any).query, agentId: req.params.agentId };
      this.handleListTools(req, res);
    });
    this.expressApp.get('/tools/agent/:agentId', (req, res) => {
      (req as any).query = { ...(req as any).query, agentId: req.params.agentId };
      this.handleListTools(req, res);
    });
    this.expressApp.get('/tools/available/:userId', this.handleListAvailableTools.bind(this));
    this.expressApp.get('/tools/categories', this.handleGetToolCategories.bind(this));
    this.expressApp.get('/providers', this.handleListProviders.bind(this));
    
    // Tool execution endpoint
    this.expressApp.post('/tools/execute', this.handleExecuteTool.bind(this));
    
    // AI Chat endpoint
    this.expressApp.post('/ai/chat', this.handleAIChat.bind(this));
    
    // Agent tool configuration
    this.expressApp.get('/agents/:agentId/tools', (req, res) => {
      const { agentId } = req.params;
      res.json({ success: true, tools: this.agentTools.get(agentId) || [] });
    });
    this.expressApp.post('/agents/:agentId/tools', (req, res) => {
      const { agentId } = req.params;
      const tools = Array.isArray(req.body?.tools) ? req.body.tools : [];
      const contexts = (req.body?.contexts && typeof req.body.contexts === 'object') ? req.body.contexts : {};
      this.agentTools.set(agentId, tools);
      this.agentContexts.set(agentId, contexts);
      res.json({ success: true, tools, contexts });
    });
    this.expressApp.get('/agents/:agentId/contexts', (req, res) => {
      const { agentId } = req.params;
      res.json({ success: true, contexts: this.agentContexts.get(agentId) || {} });
    });
    
    // Health check
    this.expressApp.get('/health', this.handleHealthCheck.bind(this));
  }

  private async initializeProviders(): Promise<void> {
    try {
      // Initialize Google provider only if credentials are provided
      if (this.config.google?.clientId && this.config.google?.clientSecret) {
        const googleAuth = new GoogleAuthProvider(
          this.config.google.clientId,
          this.config.google.clientSecret,
          this.config.google.redirectUri || 'http://localhost:8080/auth/google/callback'
        );
        
        this.oauthManager.registerProvider(googleAuth);
        const googleTools = new GoogleToolsProvider(googleAuth);
        await this.toolRegistry.registerProvider(googleTools);
        console.log('Google provider initialized successfully');

      } else {
        console.log('Google provider not configured - skipping initialization');
      }

      // Initialize Microsoft provider only if credentials are provided
      if (this.config.microsoft?.clientId && this.config.microsoft?.clientSecret) {
        const microsoftAuth = new MicrosoftAuthProvider(
          this.config.microsoft.clientId,
          this.config.microsoft.clientSecret,
          this.config.microsoft.redirectUri || 'http://localhost:8080/auth/microsoft/callback',
          this.config.microsoft.tenantId || 'common'
        );
        
        this.oauthManager.registerProvider(microsoftAuth);
        const microsoftTools = new MicrosoftToolsProvider(microsoftAuth);
        await this.toolRegistry.registerProvider(microsoftTools);
        console.log('Microsoft provider initialized successfully');

      } else {
        console.log('Microsoft provider not configured - skipping initialization');
      }

      console.log('Provider initialization completed');
      
      // Log all available tools
      const allTools = await this.toolRegistry.getAllTools();
      console.log('🔧 Total tools available after initialization:', allTools.map(t => t.name));

    } catch (error) {
      console.error('Failed to initialize providers:', error);
      throw error;
    }
  }

  private async handleAIChat(req: express.Request, res: express.Response): Promise<void> {
    try {
      const { messages, agentId, provider = 'ollama', model, modelParams } = req.body;
      
      if (!messages || !Array.isArray(messages)) {
        res.status(400).json({ error: 'messages array is required' });
        return;
      }

      // Get available tools for this agent
      let availableTools: any[] = [];
      try {
        availableTools = await this.toolRegistry.getAllTools();
        console.log('🔧 All tools loaded:', availableTools.map(t => t.name));

        if (agentId && this.agentTools.has(agentId)) {
          const allowed = new Set(this.agentTools.get(agentId));
          availableTools = availableTools.filter(tool => allowed.has(tool.name));
          console.log('🔧 Filtered tools for agent:', availableTools.map(t => t.name));
        }
      } catch (error) {
        console.warn('Failed to load tools:', error);
      }

      // Select model and provider - default to Ollama for Gemma3
      const targetProvider = provider || 'ollama';
      const targetModel = model || this.getDefaultModel(targetProvider);
      
      console.log('🔧 Model selection debug:');
      console.log('🔧 - Provider from request:', provider);
      console.log('🔧 - Model from request:', model);
      console.log('🔧 - Target provider:', targetProvider);
      console.log('🔧 - Target model:', targetModel);
      
      try {
        let result;
        
        if (targetProvider === 'ollama') {
          console.log("🔧 Using direct Ollama API to bypass SDK version issues");
          console.log("🔧 Available tools:", availableTools.length);
          console.log("🔧 Tool names:", availableTools.map(t => t.name));

          // Create tool descriptions using the actual tool schemas
          const toolDescriptions = availableTools.map(tool => {
            const schema = tool.inputSchema;
            const required = schema?.required || [];
            const properties = schema?.properties || {};
            
            // Build example arguments from the actual schema
            const exampleArgs: Record<string, any> = {};
            Object.entries(properties).forEach(([key, prop]: [string, any]) => {
              if (prop.example !== undefined) {
                exampleArgs[key] = prop.example;
              } else if (prop.default !== undefined) {
                exampleArgs[key] = prop.default;
              } else if (prop.type === 'string') {
                exampleArgs[key] = prop.description || 'string value';
              } else if (prop.type === 'number') {
                exampleArgs[key] = prop.minimum || prop.default || 1;
              } else if (prop.type === 'boolean') {
                exampleArgs[key] = prop.default !== undefined ? prop.default : true;
              } else if (prop.type === 'array') {
                exampleArgs[key] = prop.items?.example || prop.default || [];
              } else {
                exampleArgs[key] = prop.description || 'value';
              }
            });
            
            // Only include required parameters in the example
            const requiredExampleArgs: Record<string, any> = {};
            required.forEach((key: string) => {
              if (exampleArgs[key] !== undefined) {
                requiredExampleArgs[key] = exampleArgs[key];
              }
            });
            
            // If no required params, include at least one example param
            const finalArgs = Object.keys(requiredExampleArgs).length > 0 ? requiredExampleArgs : exampleArgs;
            
            return `- ${tool.name}: ${tool.description}
  Schema: ${JSON.stringify(schema, null, 2)}
  Example: <tool_use>
tool_name: ${tool.name}
arguments: ${JSON.stringify(finalArgs)}
</tool_use>`;
          }).join('\n\n');

          // Prepare messages with tool information
          const ollamaMessages = [
            {
              role: 'system',
              content: `You are a helpful assistant with access to tools. When handling user requests:

1. **Think step by step** - Always start by explaining your reasoning and plan
2. **Use tools in logical order** - For tools, use other tools to get the information you need before invoking other tools.
3. **Show your thought process** - Include detailed explanations before and between tool calls
4. **One tool at a time** - Use one tool per response, wait for results before proceeding

For tool calls, use this exact format:

<tool_use>
tool_name: EXACT_TOOL_NAME
arguments: {"parameter": "actual_value"}
</tool_use>

IMPORTANT: 
- Use actual values, not schema descriptions
- Always explain your reasoning before making tool calls
- Match parameter names exactly as shown in examples
- For email requests: NEVER guess email addresses, always find contacts first

Available tools:
${toolDescriptions}`
            },
            ...messages
          ];

          // Call Ollama API directly
          console.log('🔧 Making direct Ollama API call');
          
          // Use frontend model parameters if provided, otherwise use defaults
          const ollamaOptions = modelParams?.ollamaParams || {
            temperature: 0.7,
            num_predict: 512,
            num_ctx: 4096,
            num_thread: -1,
            top_k: 40,
            top_p: 0.9,
            repeat_penalty: 1.1,
            seed: -1,
            tfs_z: 1.0,
            typical_p: 1.0,
            mirostat: 0,
            mirostat_eta: 0.1,
            mirostat_tau: 5.0
          };
          
          console.log('🔧 Using Ollama options:', ollamaOptions);
          
          const ollamaResponse = await fetch('http://localhost:11434/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: targetModel,
              messages: ollamaMessages,
              stream: false,
              options: ollamaOptions
            })
          });

          if (!ollamaResponse.ok) {
            throw new Error(`Ollama API error: ${ollamaResponse.status} ${ollamaResponse.statusText}`);
          }

          const ollamaData = await ollamaResponse.json();
          console.log('🔧 Direct Ollama response received:', {
            messageLength: ollamaData.message?.content?.length || 0,
            preview: ollamaData.message?.content?.substring(0, 200) + '...'
          });

          result = {
            text: ollamaData.message?.content || '',
            toolCalls: [] as Array<{name: string, arguments: Record<string, any>}>
          };

          // Parse tool calls for Ollama models (but don't execute them immediately)
          console.log('🔍 Checking for text-based tool calls in Ollama response');
          console.log('🔍 AI response text preview:', result.text?.substring(0, 500) + '...');
          
          const parsedToolCalls = this.parseGemma3ToolCalls(result.text || '', availableTools);
          
          if (parsedToolCalls.length > 0) {
            console.log('🔍 Found tool calls to return as proposals:', parsedToolCalls.length);
            // Clean up tool_use blocks from the visible text but keep the reasoning
            result.text = result.text?.replace(/<tool_use>[\s\S]*?<\/tool_use>/gi, '').trim();
            // Set the parsed tool calls to be returned to frontend
            result.toolCalls = parsedToolCalls;
          }
      } else if (targetProvider === 'openai') {
        // Use OpenAI with native tool calling
        console.log("🔧 Using OpenAI with native tool calling");
        console.log("🔧 Tools available:", availableTools.map(t => t.name));

        // Add tool execution handlers
        const toolsWithExecutors: Record<string, any> = {};
        availableTools.forEach(tool => {
          toolsWithExecutors[tool.name] = {
            description: tool.description,
            parameters: tool.inputSchema || {},
            execute: async (args: Record<string, any>) => {
              console.log(`🚀 Executing tool ${tool.name} with args:`, args);
              try {
                const result = await this.toolRegistry.executeTool(tool.name, args, 'default-user');
                console.log(`✅ Tool ${tool.name} executed successfully:`, result);
                return result;
              } catch (error) {
                console.error(`❌ Tool ${tool.name} execution failed:`, error);
                throw error;
              }
            }
          };
        });

        result = await generateText({
          model: openai(targetModel),
          messages,
          tools: toolsWithExecutors,
          temperature: 0.7
        });
      } else if (targetProvider === 'anthropic') {
        // Use Anthropic with native tool calling
        console.log("🔧 Using Anthropic with native tool calling");
        console.log("🔧 Tools available:", availableTools.map(t => t.name));

        // Add tool execution handlers
        const toolsWithExecutors: Record<string, any> = {};
        availableTools.forEach(tool => {
          toolsWithExecutors[tool.name] = {
            description: tool.description,
            parameters: tool.inputSchema || {},
            execute: async (args: Record<string, any>) => {
              console.log(`🚀 Executing tool ${tool.name} with args:`, args);
              try {
                const result = await this.toolRegistry.executeTool(tool.name, args, 'default-user');
                console.log(`✅ Tool ${tool.name} executed successfully:`, result);
                return result;
              } catch (error) {
                console.error(`❌ Tool ${tool.name} execution failed:`, error);
                throw error;
              }
            }
          };
        });

        result = await generateText({
          model: anthropic(targetModel),
          messages,
          tools: toolsWithExecutors,
          temperature: 0.7
        });
      } else {
        // Unsupported provider
        res.status(400).json({
          success: false,
          error: `Provider '${targetProvider}' is not currently supported. Supported providers: ollama, openai, anthropic`
        });
        return;
      }

      // Extract tool calls from the result - check multiple possible structures
      let toolCalls = [];
      
      // Check for direct toolCalls array
      if (result.toolCalls && result.toolCalls.length > 0) {
        toolCalls = result.toolCalls.map((call: any) => ({
          name: call.toolName,
          arguments: call.args || call.arguments || {}
        }));
        console.log('🔧 Found direct tool calls:', toolCalls.length);
      }
      
      // Check for steps array (Vercel AI SDK structure)
      else if ((result as any).steps && (result as any).steps.length > 0) {
        for (const step of (result as any).steps) {
          if (step.toolCalls && step.toolCalls.length > 0) {
            toolCalls.push(...step.toolCalls.map((call: any) => ({
              name: call.toolName,
              arguments: call.args || call.arguments || {}
            })));
          }
        }
        console.log('🔧 Found tool calls in steps:', toolCalls.length);
      }
      
      // Check for toolResults (alternative structure)
      else if (result.toolResults && result.toolResults.length > 0) {
        toolCalls = result.toolResults.map((call: any) => ({
          name: call.toolName || call.name,
          arguments: call.args || call.arguments || call.parameters || {}
        }));
        console.log('🔧 Found tool results:', toolCalls.length);
      }


      // Return result with tool calls (either native or text-based)
      const finalToolCalls = result.toolCalls || toolCalls || [];
      res.json({
        success: true,
        content: result.text,
        toolCalls: finalToolCalls
      });

      } catch (error) {
        console.error('AI generation failed:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'AI generation failed'
        });
      }

    } catch (error) {
      console.error('AI chat error:', error);
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  }

  private formatToolsForAI(tools: any[]): Record<string, any> {
    const toolSet: Record<string, any> = {};
    tools.forEach(tool => {
      toolSet[tool.name] = {
        description: tool.description,
        parameters: tool.inputSchema || {}
      };
    });
    return toolSet;
  }

  private async executeMultiStepTools(
    initialToolCalls: Array<{name: string, arguments: Record<string, any>}>,
    initialResult: any,
    ollamaMessages: any[],
    targetModel: string,
    availableTools: any[],
    ollamaOptions?: any
  ): Promise<any> {
    console.log('🔄 executeMultiStepTools: Starting multi-step workflow');
    
    let currentResult = initialResult;
    let allToolResults: any[] = [];
    let conversationHistory = [...ollamaMessages];
    
    // Execute initial tool calls
    for (const toolCall of initialToolCalls) {
      try {
        console.log(`🚀 Step 1 - Executing tool: ${toolCall.name} with args:`, toolCall.arguments);
        const toolResult = await this.toolRegistry.executeTool(
          toolCall.name, 
          toolCall.arguments, 
          'default-user'
        );
        console.log(`✅ Tool ${toolCall.name} executed successfully:`, toolResult);
        
        allToolResults.push({
          toolName: toolCall.name,
          result: toolResult,
          success: true
        });
        
        // Check if this is a contact lookup and we might need to send an email next
        if (toolCall.name === 'contacts_find_person' && toolResult && typeof toolResult === 'object') {
          console.log('🔍 Contact found, checking if we need to send email next');
          
          // Add the tool result to conversation history
          conversationHistory.push({
            role: 'assistant',
            content: currentResult.text || ''
          });
          conversationHistory.push({
            role: 'user',
            content: `The contact lookup returned: ${JSON.stringify(toolResult, null, 2)}. Please continue with the next step if needed.`
          });
          
          // Ask the model for the next step
          const nextStepResponse = await fetch('http://localhost:11434/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: targetModel,
              messages: conversationHistory,
              stream: false,
              options: ollamaOptions || { 
                temperature: 0.7,
                num_predict: 512,
                num_ctx: 4096,
                num_thread: -1,
                top_k: 40,
                top_p: 0.9,
                repeat_penalty: 1.1
              }
            })
          });
          
          if (nextStepResponse.ok) {
            const nextStepData = await nextStepResponse.json();
            const nextText = nextStepData.message?.content || '';
            console.log('🔍 Next step response preview:', nextText.substring(0, 200) + '...');
            
            // Parse any new tool calls from the next step
            const nextToolCalls = this.parseGemma3ToolCalls(nextText, availableTools);
            
            if (nextToolCalls.length > 0) {
              console.log('🚀 Step 2 - Executing follow-up tools:', nextToolCalls.length);
              
              for (const nextToolCall of nextToolCalls) {
                try {
                  console.log(`🚀 Step 2 - Executing tool: ${nextToolCall.name} with args:`, nextToolCall.arguments);
                  const nextResult = await this.toolRegistry.executeTool(
                    nextToolCall.name,
                    nextToolCall.arguments,
                    'default-user'
                  );
                  console.log(`✅ Follow-up tool ${nextToolCall.name} executed successfully:`, nextResult);
                  
                  allToolResults.push({
                    toolName: nextToolCall.name,
                    result: nextResult,
                    success: true
                  });
                } catch (error) {
                  console.error(`❌ Follow-up tool ${nextToolCall.name} execution failed:`, error);
                  allToolResults.push({
                    toolName: nextToolCall.name,
                    error: error instanceof Error ? error.message : String(error),
                    success: false
                  });
                }
              }
            }
            
            // Combine the original text with the next step text
            currentResult.text = (currentResult.text || '') + '\n\n' + nextText;
          }
        }
        
      } catch (error) {
        console.error(`❌ Tool ${toolCall.name} execution failed:`, error);
        allToolResults.push({
          toolName: toolCall.name,
          error: error instanceof Error ? error.message : String(error),
          success: false
        });
      }
    }
    
    // Update the response with all tool execution results
    let updatedText = currentResult.text || '';
    
    // Add tool results to the response
    for (const toolResult of allToolResults) {
      if (toolResult.success) {
        const resultText = typeof toolResult.result === 'string' 
          ? toolResult.result 
          : JSON.stringify(toolResult.result, null, 2);
        updatedText += `\n\n**Tool Result (${toolResult.toolName}):**\n${resultText}`;
      } else {
        updatedText += `\n\n**Tool Error (${toolResult.toolName}):**\n${toolResult.error}`;
      }
    }
    
    // Clean up tool_use blocks from the visible text
    updatedText = updatedText.replace(/<tool_use>[\s\S]*?<\/tool_use>/gi, '').trim();
    
    console.log('🔄 executeMultiStepTools: Multi-step workflow completed with', allToolResults.length, 'tool results');
    return { ...currentResult, text: updatedText };
  }

  private parseGemma3ToolCalls(text: string, availableTools: any[]): Array<{name: string, arguments: Record<string, any>}> {
    console.log('🔍 parseGemma3ToolCalls called with text preview:', text.substring(0, 300) + '...');
    const toolCalls: Array<{name: string, arguments: Record<string, any>}> = [];
    
    // Create a set of available tool names for faster lookup
    const availableToolNames = new Set(availableTools.map(t => t.name));
    
    // Primary patterns for different formats
    const patterns = [
      // Pattern 1: <tool_use>tool_name: xxx\narguments: {...}</tool_use>
      /<tool_use>\s*tool_name:\s*([a-z_]+)\s*arguments:\s*(\{[^}]*\})\s*<\/tool_use>/gi,
      // Pattern 2: ```tool_use\ntool_name: xxx\narguments: {...}\n```
      /```tool_use\s*\n\s*tool_name:\s*([a-z_]+)\s*\n\s*arguments:\s*(\{[\s\S]*?\})\s*\n\s*```/gi,
      // Pattern 3: <tool_use>\ntoolname: TOOLNAME\narguments: {...}\n</tool_use>
      /<tool_use>\s*\n\s*([a-z_]+):\s*[A-Z_]+\s*\n\s*arguments:\s*(\{[^}]*\})\s*\n\s*<\/tool_use>/gi
    ];
    
    for (const pattern of patterns) {
      let match;
      while ((match = pattern.exec(text)) !== null) {
        const toolName = match[1];
        const argsString = match[2];
        
        if (!availableToolNames.has(toolName)) {
          console.log(`⚠️ Tool ${toolName} not available, skipping`);
          continue;
        }
        
        if (toolCalls.some(tc => tc.name === toolName)) {
          console.log(`⚠️ Tool ${toolName} already found, skipping duplicate`);
          continue;
        }
        
        let args: Record<string, any> = {};
        try {
          const parsedArgs = JSON.parse(argsString);
          
          // Handle nested format like {"query":{"type":"string","value":"John Smith"}}
          if (typeof parsedArgs === 'object') {
            for (const [key, value] of Object.entries(parsedArgs)) {
              if (typeof value === 'object' && value !== null && 'value' in value) {
                // Extract the actual value from nested structure
                args[key] = (value as any).value;
              } else {
                args[key] = value;
              }
            }
          }
          
          console.log(`✅ Parsed tool call: ${toolName} with args:`, args);
        } catch (error) {
          console.warn(`Failed to parse JSON arguments for ${toolName}:`, argsString, error);
          continue;
        }
        
        toolCalls.push({ name: toolName, arguments: args });
      }
    }
    
    // Fallback patterns if the primary pattern doesn't work
    if (toolCalls.length === 0) {
      const fallbackPatterns = [
        // Pattern 1: tool_name followed by arguments on next line
        /tool_name:\s*([a-z_]+)\s*(?:\n|\s)+arguments:\s*(\{[^}]*\})/gi,
        // Pattern 2: Use/Call tool syntax
        /(?:use|call)\s+(?:tool:?\s*)?([a-z_]+)\s*(?:with)?\s*(?:args?:?\s*)?(\{[^}]*\})/gi,
        // Pattern 3: Direct function call
        /([a-z_]+)\s*\(([^)]*)\)/gi
      ];
      
      for (const pattern of fallbackPatterns) {
        let fallbackMatch;
        while ((fallbackMatch = pattern.exec(text)) !== null) {
          const toolName = fallbackMatch[1];
          const argsString = fallbackMatch[2] || '{}';
          
          if (!availableToolNames.has(toolName)) continue;
          if (toolCalls.some(tc => tc.name === toolName)) continue;
          
          let args: Record<string, any> = {};
          try {
            if (argsString.startsWith('{')) {
              args = JSON.parse(argsString);
            } else {
              // Parse key=value pairs for function call syntax
              const pairs = argsString.split(',').map(p => p.trim()).filter(p => p);
              for (const pair of pairs) {
                if (pair.includes('=')) {
                  const [key, value] = pair.split('=').map(s => s.trim());
                  const cleanValue = value.replace(/^["']|["']$/g, '');
                  args[key] = cleanValue;
                }
              }
            }
            toolCalls.push({ name: toolName, arguments: args });
            console.log(`🔄 Fallback parsed: ${toolName} with args:`, args);
          } catch (error) {
            console.warn(`Failed to parse fallback arguments for ${toolName}:`, argsString);
          }
        }
      }
    }
    
    console.log(`🔍 Total tool calls extracted: ${toolCalls.length}`);
    return toolCalls;
  }





  private getDefaultModel(provider: string): string {
    switch (provider) {
      case 'openai':
        return 'gpt-4o';
      case 'anthropic':
        return 'claude-3-5-sonnet-20241022';
      case 'ollama':
        return 'gemma3:4b-it-qat'; // Updated to use the tool-enabled Gemma3 model
      default:
        return 'gemma3:4b-it-qat';
    }
  }

  // ... rest of the server methods (handleAuthStart, handleExecuteTool, etc.) would be the same as the original server
  // For brevity, I'll include just the essential ones

  private async handleAuthStart(req: express.Request, res: express.Response): Promise<void> {
    try {
      const { provider } = req.params;
      const { userId, redirectUrl } = req.query;
      const authUrl = this.oauthManager.generateAuthUrl(provider, userId as string, redirectUrl as string);
      res.redirect(authUrl);
    } catch (error) {
      console.error('Auth start error:', error);
      res.status(400).json({ error: error instanceof Error ? error.message : 'Unknown error' });
    }
  }

  private async handleAuthCallback(req: express.Request, res: express.Response): Promise<void> {
    try {
      const { provider } = req.params;
      const { code, state, error } = req.query;
      if (error) {
        throw new Error(`OAuth error: ${error}`);
      }
      const connection = await this.oauthManager.handleCallback(state as string, code as string);
      res.json({
        success: true,
        connection: {
          id: connection.id,
          providerId: connection.providerId,
          providerName: connection.providerName,
          createdAt: connection.createdAt
        }
      });
    } catch (error) {
      console.error('Auth callback error:', error);
      res.status(400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  }

  private handleGetConnections(req: express.Request, res: express.Response): void {
    const { userId } = req.params;
    const connections = this.oauthManager.getUserConnections(userId);
    res.json({
      connections: connections.map(conn => ({
        id: conn.id,
        providerId: conn.providerId,
        providerName: conn.providerName,
        createdAt: conn.createdAt,
        updatedAt: conn.updatedAt
      }))
    });
  }

  private handleRevokeConnection(req: express.Request, res: express.Response): void {
    const { userId, provider } = req.params;
    const revoked = this.oauthManager.revokeConnection(userId, provider);
    res.json({ success: revoked });
  }

  private handleListTools(req: express.Request, res: express.Response): void {
    const agentId = (req as any).query?.agentId || undefined;
    let tools = this.toolRegistry.getAllTools();
    if (agentId && this.agentTools.has(agentId)) {
      const allowed = new Set(this.agentTools.get(agentId));
      tools = tools.filter(t => allowed.has(t.name));
    }
    res.json({ tools });
  }

  private handleListAvailableTools(req: express.Request, res: express.Response): void {
    const { userId } = req.params;
    const availableTools = this.toolRegistry.getAvailableTools(userId);
    const unavailableTools = this.toolRegistry.getUnavailableTools(userId);
    
    res.json({ 
      available: availableTools,
      unavailable: unavailableTools
    });
  }

  private handleGetToolCategories(req: express.Request, res: express.Response): void {
    const categories = this.toolRegistry.getToolCategories();
    res.json({ categories });
  }

  private handleListProviders(req: express.Request, res: express.Response): void {
    const providers = this.oauthManager.getAllProviders();
    res.json({
      providers: providers.map(provider => ({
        id: provider.id,
        name: provider.name,
        scopes: provider.config.scopes
      }))
    });
  }

  private async handleExecuteTool(req: express.Request, res: express.Response): Promise<void> {
    try {
      const { toolName, arguments: args, userId, agentId, provider } = req.body;
      
      if (!toolName || !userId) {
        res.status(400).json({ error: 'toolName and userId are required' });
        return;
      }

      if (agentId && this.agentTools.has(agentId)) {
        const allowed = new Set(this.agentTools.get(agentId));
        if (!allowed.has(toolName)) {
          res.status(400).json({ error: `Unknown tool: ${toolName}` });
          return;
        }
      }

      // If provider is specified, use it directly; otherwise let the tool registry find it
      const result = await this.toolRegistry.executeTool(toolName, args || {}, userId, provider);
      res.json({ success: true, result });
    } catch (error) {
      console.error('Tool execution error:', error);
      res.status(500).json({ 
        success: false, 
        error: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  }

  private handleHealthCheck(req: express.Request, res: express.Response): void {
    const health = this.toolRegistry.getHealthStatus();
    res.json({
      status: 'healthy',
      timestamp: new Date().toISOString(),
      ...health
    });
  }

  private setupMCPHandlers(): void {
    // List available tools
    this.server.setRequestHandler(ListToolsRequestSchema, async (request) => {
      const userId = request.params?.userId as string || 'anonymous';
      const availableTools = this.toolRegistry.getAvailableTools(userId);
      
      return {
        tools: availableTools.map(tool => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema
        }))
      };
    });

    // Execute tools
    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: args } = request.params;
      const userId = (request as any).meta?.userId as string || 'anonymous';

      try {
        const result = await this.toolRegistry.executeTool(name, args || {}, userId);
        
        return {
          content: [
            {
              type: 'text',
              text: typeof result === 'string' ? result : JSON.stringify(result, null, 2)
            }
          ]
        };
      } catch (error) {
        return {
          content: [
            {
              type: 'text',
              text: `Error: ${error instanceof Error ? error.message : 'Unknown error'}`
            }
          ]
        };
      }
    });

    // List resources
    this.server.setRequestHandler(ListResourcesRequestSchema, async (request) => {
      return {
        resources: []
      };
    });

    // Read resource
    this.server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
      const { uri } = request.params;
      
      if (uri.startsWith('file://')) {
        // Handle file resources
        const filePath = uri.replace('file://', '');
        try {
          const fs = await import('fs/promises');
          const content = await fs.readFile(filePath, 'utf-8');
          return {
            contents: [
              {
                uri,
                mimeType: 'text/plain',
                text: content
              }
            ]
          };
        } catch (error) {
          throw new Error(`Failed to read file: ${error}`);
        }
      }
      
      throw new Error(`Unknown resource: ${uri}`);
    });
  }

  async start(): Promise<void> {
    const port = this.config.serverPort || 8080;
    const host = this.config.serverHost || 'localhost';
    
    return new Promise((resolve, reject) => {
      this.httpServer = this.expressApp.listen(port, host, () => {
        console.log(`Completion Server running on http://${host}:${port}`);
        
        // Start MCP server on stdio
        const transport = new StdioServerTransport();
        this.server.connect(transport);
        console.log('Completion Server connected via stdio');
        
        resolve();
      });
      
      this.httpServer.on('error', reject);
    });
  }

  async stop(): Promise<void> {
    if (this.httpServer) {
      return new Promise((resolve) => {
        this.httpServer.close(() => {
          console.log('Completion Server stopped');
          resolve();
        });
      });
    }
  }
}
