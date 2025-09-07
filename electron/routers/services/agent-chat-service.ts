import { Request, Response } from 'express';
import { streamText, type CoreMessage } from 'ai';
import { createOllama } from 'ollama-ai-provider';

import { AgentManagementService } from './agent-management-service.js';
import { ModelManagementService } from './model-management-service.js';
import { Message, Chat } from '../../../shared/types/message-types.js';
import { AgentConfig } from '../../../shared/types/agent-types.js';

// Types for model request building
interface OllamaMessage {
  role: 'user' | 'system' | 'assistant';
  content: string;
}

interface OllamaModelRequest {
  model: string;
  messages: OllamaMessage[];
  stream: boolean;
  options: {
    temperature?: number;
    top_p?: number;
    top_k?: number;
    keep_alive?: string;
    num_predict?: number;
    max_tokens?: number;
    frequency_penalty?: number;
    presence_penalty?: number;
  };
}

interface ModelRequestParams {
  agent: AgentConfig;
  messages: Message[];
  systemPrompt: string;
  currentChat?: Chat;
}

export class AgentChatService {
  private modelManagementService: ModelManagementService;
  private activeStreams: Map<string, AbortController> = new Map();

  constructor(
    private toolRegistry: any,
    private chatService: any,
    private agentManagementService: AgentManagementService
  ) {
    this.modelManagementService = new ModelManagementService();
  }

  // Method to cancel a stream for a specific chat
  cancelStream(chatId: string): boolean {
    const controller = this.activeStreams.get(chatId);
    if (controller) {
      controller.abort();
      this.activeStreams.delete(chatId);
      return true;
    }
    return false;
  }

  // Method to cancel all active streams
  cancelAllStreams(): number {
    let cancelled = 0;
    for (const [chatId, controller] of this.activeStreams.entries()) {
      controller.abort();
      cancelled++;
    }
    this.activeStreams.clear();
    return cancelled;
  }

  async sendMessage(req: Request, res: Response) {
    try {
      const { agentId } = req.params;
      const { modelRequest, userId, chatId }: { modelRequest: OllamaModelRequest, userId: string, chatId: string } = req.body;


      if (!modelRequest || !modelRequest.messages || !Array.isArray(modelRequest.messages) || modelRequest.messages.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'Invalid modelRequest or messages array',
        });
      }

      if (!userId) {
        return res.status(400).json({
          success: false,
          error: 'userId is required',
        });
      }

      // Simplified: Just pass the pre-built model request to streaming
      return await this.handleStreamingResponse(req, res, modelRequest, chatId);
    } catch (error) {
      console.error('Agent send error:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  private async handleStreamingResponse(
    req: Request,
    res: Response,
    modelRequest: OllamaModelRequest,
    chatId: string
  ) {
    // Get model configuration from the request
    const modelId = modelRequest.model;
    const modelConfig = await this.modelManagementService.getModel(modelId);
    if (!modelConfig) {
      throw new Error(`Model ${modelId} not found`);
    }

    // Simplified: Use the pre-built model request from frontend
    const { userId } = req.body;

    // Create abort controller for this stream
    const abortController = new AbortController();
    if (chatId) {
      // Cancel any existing stream for this chat
      this.cancelStream(chatId);
      // Store new controller
      this.activeStreams.set(chatId, abortController);
    }

    // Set up SSE headers
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Cache-Control',
    });

    // Clean up controller when client disconnects
    req.on('close', () => {
      if (chatId) {
        this.cancelStream(chatId);
      }
    });

    try {
      // Log for debugging
      const totalContentLength = modelRequest.messages.reduce((total, msg) => total + msg.content.length, 0);
      const estimatedInputTokens = Math.ceil(totalContentLength / 4);
      console.log(`📤 [BACKEND] Streaming ${modelRequest.messages.length} messages, ~${estimatedInputTokens} tokens`);


      // Use direct Ollama API call with concurrent support and abort controller
      const response = await fetch('http://localhost:11434/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(modelRequest),
        signal: abortController.signal,
      });

      if (!response.body) {
        throw new Error('No response body from Ollama');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let fullResponse = '';
      let isComplete = false;

      try {
        while (!isComplete) {
          const { done, value } = await reader.read();

          if (done) {
            isComplete = true;
            break;
          }

          const chunk = decoder.decode(value);
          const lines = chunk.split('\n').filter(line => line.trim());

          for (const line of lines) {
            try {
              const data = JSON.parse(line);
              if (data.message && data.message.content) {
                const content = data.message.content;
                fullResponse += content;

                // Send the chunk to the frontend immediately without filtering
                // Filtering will happen at the frontend level
                const streamData = JSON.stringify({ text: content, done: false, chatId });
                res.write(`data: ${streamData}\n\n`);
              }

              // Check if this chunk indicates completion
              if (data.done) {
                isComplete = true;
              }
            } catch (parseError) {
            }
          }
        }
      } finally {
        reader.releaseLock();
        // Clean up this stream from active streams
        if (chatId) {
          this.activeStreams.delete(chatId);
        }
      }


      // Only end response if no auto-tools were executed (manual approval case)
      if (!res.writableEnded) {
        const doneData = JSON.stringify({ text: '', done: true, chatId });
        res.write(`data: ${doneData}\n\n`);
        res.end();
      }

    } catch (streamError: any) {
      // Clean up active stream
      if (chatId) {
        this.activeStreams.delete(chatId);
      }

      // Handle AbortError (stream was cancelled)
      if (streamError.name === 'AbortError') {
        if (!res.writableEnded) {
          const cancelledData = JSON.stringify({
            text: '',
            done: true,
            chatId,
            cancelled: true,
          });
          res.write(`data: ${cancelledData}\n\n`);
          res.end();
        }
        return;
      }

      const errorMessage = streamError instanceof Error ? streamError.message : 'Unknown error';
      console.error('Streaming failed:', errorMessage);
      if (!res.writableEnded) {
        const errorData = JSON.stringify({
          text: `Error: ${errorMessage}`,
          done: true,
          chatId,
          error: errorMessage,
        });
        res.write(`data: ${errorData}\n\n`);
        res.end();
      }
    }
  }


  // Build system prompt for an agent
  private async buildSystemPrompt(agent: AgentConfig): Promise<string> {
    const agentDescription = agent.description || 'You are a helpful AI assistant.';

    // Build system prompt with agent description and tool instructions
    const agenttoolIds = agent.toolIds || [];
    const allTools = this.toolRegistry.getAllTools();
    const systemTools = ['conversation_complete', 'prompt_user', 'analyze_context'];
    const allRequiredTools = [...new Set([...agenttoolIds, ...systemTools])];
    const agentToolsList = allTools.filter((tool: any) => allRequiredTools.includes(tool.id));

    // Helper function to describe schema properties recursively
    const describeProperty = (prop: any, indent = '    '): string => {
      let propDesc = `${prop.type}`;
      
      if (prop.type === 'array' && prop.items) {
        if (prop.items.type === 'object' && prop.items.properties) {
          const itemProps = Object.entries(prop.items.properties).map(([itemName, itemProp]: [string, any]) => {
            const itemDesc = itemProp.description ? ` - ${itemProp.description}` : '';
            return `${indent}  • ${itemName} (${describeProperty(itemProp, indent + '  ')})${itemDesc}`;
          }).join('\n');
          propDesc = `array of objects:\n${itemProps}`;
        } else {
          propDesc = `array of ${prop.items.type}`;
        }
      } else if (prop.type === 'object' && prop.properties) {
        const objProps = Object.entries(prop.properties).map(([objName, objProp]: [string, any]) => {
          const objDesc = objProp.description ? ` - ${objProp.description}` : '';
          return `${indent}  • ${objName} (${describeProperty(objProp, indent + '  ')})${objDesc}`;
        }).join('\n');
        propDesc = `object:\n${objProps}`;
      }
      
      return propDesc;
    };

    // Build tool descriptions for system prompt with detailed parameter and output descriptions
    const toolDescriptions = agentToolsList
      .map((tool: any) => {
        let description = `${tool.id} - ${tool.description}`;
        
        // Add input parameters with descriptions
        if (tool.inputSchema?.properties) {
          const params = Object.entries(tool.inputSchema.properties).map(([name, prop]: [string, any]) => {
            const isRequired = tool.inputSchema.required?.includes(name);
            const paramDesc = prop.description ? ` - ${prop.description}` : '';
            const propType = describeProperty(prop);
            return `${name} (${propType})${isRequired ? '' : '?'}${paramDesc}`;
          });
          if (params.length > 0) {
            description += `\n  Parameters:\n${params.map((p: string) => `    • ${p}`).join('\n')}`;
          }
        }
        
        // Add output schema information
        if (tool.outputSchema?.properties) {
          const outputs = Object.entries(tool.outputSchema.properties).map(([name, prop]: [string, any]) => {
            const outputDesc = prop.description ? ` - ${prop.description}` : '';
            const propType = describeProperty(prop);
            return `${name} (${propType})${outputDesc}`;
          });
          if (outputs.length > 0) {
            description += `\n  Returns:\n${outputs.map((o: string) => `    • ${o}`).join('\n')}`;
          }
        }
        
        return description;
      })
      .join('\n\n');

    const systemPrompt = `${agentDescription}
/nothink

CRITICAL: Do not make up tool inputs. Use other tools to get the information you need. When calling any tool, every argument value must be copied verbatim from the most recent tool output or the user message. If a required value is not available, call a listing/search tool to obtain it.

CRITICAL: Avoid asking the user for help as much as possible. If one tool doesn't give the necessary information, try another tool WITHOUT asking the user for help.

CRITICAL: The system may respond content that includes preview format like "Preview text...\\$\{VAR_X\}". When you see this format, the \\$\{VAR_X\} references variables that contain the full content. The preview is just a summary to save context space. Do not ask the user about these variables or try to expand them - they are automatically handled by the system.

CRITICAL: When the user asks you to analyze context, summarize data, or provide insights about information in the conversation, you MUST use the analyze_context tool. Never generate fake analysis or make up information - always use the analyze_context tool to access and analyze actual context variables and data.

Available tools:
${toolDescriptions}`;

    return systemPrompt;
  }

  // Get system prompt for an agent
  public async getSystemPrompt(agentId: string): Promise<string> {
    const agent = await this.agentManagementService.getAgent(agentId);
    if (!agent) {
      throw new Error(`Agent ${agentId} not found`);
    }
    
    return await this.buildSystemPrompt(agent);
  }

}
