#!/usr/bin/env node
/**
 * ollama-bridge.ts
 *
 * A bridge script that connects to a local Ollama server and emits streaming events
 * compatible with Aglit's provider infrastructure.
 *
 * Usage: node ollama-bridge.ts <endpointUrl> <modelId>
 *
 * Expects user prompts on stdin (one line per prompt).
 * Emits events to stdout in JSON format.
 */

import * as readline from 'readline';

interface OllamaChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

interface OllamaToolCall {
  id: string;
  function: {
    name: string;
    arguments: Record<string, any>;
  };
}

interface OllamaStreamChunk {
  model: string;
  created_at: string;
  message?: {
    role: string;
    content: string;
    tool_calls?: OllamaToolCall[];
  };
  done: boolean;
  done_reason?: string;
}

interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: object;
}

function streamEvent(event: object) {
  process.stdout.write(JSON.stringify(event) + '\n');
}

// Global tools list - will be populated from MCP
let availableTools: ToolDefinition[] = [];

async function streamChat(
  endpointUrl: string,
  modelId: string,
  messages: OllamaChatMessage[]
): Promise<void> {
  const url = `${endpointUrl}/api/chat`;

  // Convert tools to Ollama format
  const ollamaTools = availableTools.map(tool => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  }));

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: modelId,
        messages,
        stream: true,
        ...(ollamaTools.length > 0 ? { tools: ollamaTools } : {}),
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      streamEvent({
        type: 'error',
        message: `Ollama API error: ${response.status} ${errorText}`,
      });
      return;
    }

    streamEvent({ type: 'assistant_response_start' });

    const reader = response.body?.getReader();
    if (!reader) {
      streamEvent({ type: 'error', message: 'No response body' });
      return;
    }

    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });

      // Process complete lines
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (!line.trim()) continue;

        try {
          const chunk: OllamaStreamChunk = JSON.parse(line);

          if (chunk.message?.content) {
            streamEvent({
              type: 'assistant_response_chunk',
              chunk: chunk.message.content,
            });
          }

          // Handle tool calls
          if (chunk.message?.tool_calls && chunk.message.tool_calls.length > 0) {
            for (const toolCall of chunk.message.tool_calls) {
              streamEvent({
                type: 'tool_start',
                data: {
                  id: toolCall.id || `tool_${Date.now()}`,
                  toolName: toolCall.function.name,
                  arguments: toolCall.function.arguments,
                },
              });
            }
          }

          if (chunk.done) {
            streamEvent({ type: 'assistant_response_stop' });
          }
        } catch (parseError) {
          // Skip malformed JSON lines
        }
      }
    }

    // Process any remaining buffer
    if (buffer.trim()) {
      try {
        const chunk: OllamaStreamChunk = JSON.parse(buffer);
        if (chunk.message?.content) {
          streamEvent({
            type: 'assistant_response_chunk',
            chunk: chunk.message.content,
          });
        }
        // Handle tool calls in final chunk
        if (chunk.message?.tool_calls && chunk.message.tool_calls.length > 0) {
          for (const toolCall of chunk.message.tool_calls) {
            streamEvent({
              type: 'tool_start',
              data: {
                id: toolCall.id || `tool_${Date.now()}`,
                toolName: toolCall.function.name,
                arguments: toolCall.function.arguments,
              },
            });
          }
        }
        if (chunk.done) {
          streamEvent({ type: 'assistant_response_stop' });
        }
      } catch {
        // Skip malformed JSON
      }
    }
  } catch (error: any) {
    streamEvent({
      type: 'error',
      message: `Failed to connect to Ollama: ${error.message}`,
    });
  }
}

async function main() {
  const [endpointUrl, modelId] = process.argv.slice(2);

  if (!endpointUrl || !modelId) {
    console.error('Usage: ollama-bridge.ts <endpointUrl> <modelId>');
    console.error('Example: ollama-bridge.ts http://localhost:11434 llama3:8b');
    process.exit(1);
  }

  // Test connection
  try {
    const tagsResponse = await fetch(`${endpointUrl}/api/tags`);
    if (!tagsResponse.ok) {
      streamEvent({
        type: 'error',
        message: `Cannot connect to Ollama at ${endpointUrl}: ${tagsResponse.status}`,
      });
      process.exit(1);
    }
  } catch (error: any) {
    streamEvent({
      type: 'error',
      message: `Cannot connect to Ollama at ${endpointUrl}: ${error.message}`,
    });
    process.exit(1);
  }

  streamEvent({
    type: 'init',
    message: `Connected to Ollama at ${endpointUrl}, using model ${modelId}`,
  });

  const conversationHistory: OllamaChatMessage[] = [];
  const pendingLines: string[] = [];
  let isProcessing = false;

  async function processLine(line: string) {
    if (!line.trim()) return;

    try {
      // Try to parse as JSON (in case system sends structured input)
      const input = JSON.parse(line);

      // Handle tool definitions
      if (input.type === 'set_tools' && Array.isArray(input.tools)) {
        availableTools = input.tools;
        streamEvent({ type: 'tools_loaded', count: availableTools.length });
        return;
      }

      // Handle tool result (to continue conversation after tool execution)
      if (input.type === 'tool_result') {
        conversationHistory.push({
          role: 'assistant' as const,
          content: `Tool ${input.toolName} returned: ${JSON.stringify(input.result)}`,
        });
        await streamChat(endpointUrl, modelId, conversationHistory);
        return;
      }

      // Handle regular messages
      if (input.role && input.content) {
        conversationHistory.push(input as OllamaChatMessage);
      } else if (input.prompt) {
        conversationHistory.push({ role: 'user', content: input.prompt });
      } else if (typeof input === 'string') {
        conversationHistory.push({ role: 'user', content: input });
      } else if (input.message) {
        conversationHistory.push({ role: 'user', content: input.message });
      }
    } catch {
      // Plain text input - treat as user message
      conversationHistory.push({ role: 'user', content: line });
    }

    await streamChat(endpointUrl, modelId, conversationHistory);
  }

  async function processQueue() {
    if (isProcessing) return;
    isProcessing = true;

    while (pendingLines.length > 0) {
      const line = pendingLines.shift()!;
      await processLine(line);
    }

    isProcessing = false;
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false,
  });

  rl.on('line', (line: string) => {
    pendingLines.push(line);
    processQueue();
  });

  rl.on('close', () => {
    // Allow any pending processing to complete
    setTimeout(() => process.exit(0), 100);
  });
}

main();
