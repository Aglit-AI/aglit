import { Request, Response } from 'express';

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
}
