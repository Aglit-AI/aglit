import { Router, Request, Response } from 'express';
import { createOllama } from 'ollama-ai-provider';
import { streamText } from 'ai';

interface ChatRouterDependencies {
  // Add any dependencies needed for chat functionality
}

interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp?: Date;
}

interface ChatRequest {
  messages: ChatMessage[];
  agentId?: string;
  provider?: string;
  model?: string;
  systemPrompt?: string;
}

interface ChatResponse {
  success: boolean;
  content?: string;
  toolCalls?: Array<{
    name: string;
    arguments: Record<string, any>;
  }>;
  error?: string;
}

export function createChatRouter(deps: ChatRouterDependencies) {
  const router = Router();

  // GET /chat/test - Simple test endpoint
  router.get('/test', (req: Request, res: Response) => {
    res.json({
      success: true,
      message: 'Chat router is working!',
      timestamp: new Date().toISOString()
    });
  });

  // POST /chat/send - Send a chat message and get AI response
  router.post('/send', async (req: Request, res: Response) => {
    try {
      const { messages, agentId, provider = 'ollama', model = 'qwen2.5:7b-instruct', systemPrompt }: ChatRequest = req.body;

      if (!messages || !Array.isArray(messages) || messages.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'Invalid messages array'
        });
      }

      // Check if client wants streaming
      const wantsStreaming = req.headers.accept?.includes('text/event-stream') || 
                            req.headers['x-streaming'] === 'true';

      // Reduced logging - only log essential info
      console.log(`🔧 Chat request - ${messages.length} messages, streaming: ${wantsStreaming}, model: ${model}`);

      if (wantsStreaming) {
        // Set up SSE headers
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Cache-Control'
        });

        // Use Ollama with specified model
        const ollama = createOllama({
          baseURL: 'http://localhost:11434/api',
        });

        // Prepare messages for the AI model
        const aiMessages = messages.map(msg => ({
          role: msg.role,
          content: msg.content
        }));

        // Add system prompt if provided
        if (systemPrompt) {
          aiMessages.unshift({
            role: 'system',
            content: systemPrompt
          });
        }

        try {
          // Reduced logging - only log start and completion
          console.log(`🔧 Starting AI streaming with ${aiMessages.length} messages...`);
          
          // Stream the response
          const result = await streamText({
            model: ollama(model) as any,
            messages: aiMessages,
            temperature: 0.7
          });

          // Stream each chunk
          for await (const chunk of result.textStream) {
            const data = JSON.stringify({ text: chunk, done: false });
            res.write(`data: ${data}\n\n`);
          }

          // Send final done event
          const doneData = JSON.stringify({ text: '', done: true });
          res.write(`data: ${doneData}\n\n`);
          res.end();
          
          console.log(`🔧 Streaming completed successfully`);
        } catch (streamError) {
          console.error('Streaming failed:', streamError);
          const errorData = JSON.stringify({ 
            text: 'Sorry, I encountered an error while processing your request. Please try again.',
            done: true,
            error: streamError instanceof Error ? streamError.message : 'Unknown error'
          });
          res.write(`data: ${errorData}\n\n`);
          res.end();
        }
      } else {
        // Non-streaming response for compatibility
        // Use Ollama with specified model
        const ollama = createOllama({
          baseURL: 'http://localhost:11434/api',
        });

        // Prepare messages for the AI model
        const aiMessages = messages.map(msg => ({
          role: msg.role,
          content: msg.content
        }));

        // Add system prompt if provided
        if (systemPrompt) {
          aiMessages.unshift({
            role: 'system',
            content: systemPrompt
          });
        }

        // For non-streaming, we'll use a simple approach without tools
        // TODO: Integrate with tool system when available
        const result = await streamText({
          model: ollama(model) as any,
          messages: aiMessages,
          temperature: 0.7
        });

        // Get the final text content
        const content = await result.text;

        const response: ChatResponse = {
          success: true,
          content: content
        };

        res.json(response);
      }

    } catch (error) {
      console.error('Chat request failed:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  });

  // GET /chat/health - Health check for chat service
  router.get('/health', (req: Request, res: Response) => {
    res.json({
      success: true,
      status: 'healthy',
      service: 'ollama-chat-router',
      timestamp: new Date().toISOString()
    });
  });

  return router;
}

