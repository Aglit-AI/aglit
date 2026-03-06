#!/usr/bin/env node
/**
 * ollama-bridge.mjs
 *
 * ESM bridge script for Ollama that avoids tsx/runtime transpilation dependencies.
 * Usage: node ollama-bridge.mjs <endpointUrl> <modelId>
 */

import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const AI_SDK_MODE = process.env.AGLIT_OLLAMA_USE_AI_SDK !== '0';
const moduleRequire = createRequire(import.meta.url);
const currentFilePath = fileURLToPath(import.meta.url);

function resolveFirstAvailableModule(specifier) {
  const searchRoots = [
    process.cwd(),
    path.resolve(process.cwd(), '..'),
    path.resolve(process.cwd(), '..', '..'),
    path.resolve(process.cwd(), 'packages', 'desktop-app'),
    path.resolve(process.cwd(), 'packages', 'desktop-app', 'api'),
    path.resolve(path.dirname(currentFilePath), '..', '..', '..', '..'),
  ];

  for (const root of searchRoots) {
    try {
      return moduleRequire.resolve(specifier, { paths: [root] });
    } catch {
      // Try the next candidate root.
    }
  }

  return moduleRequire.resolve(specifier);
}

const toOpenAICompatibleBaseUrl = endpointUrl =>
  endpointUrl.endsWith('/v1') ? endpointUrl : `${endpointUrl.replace(/\/+$/, '')}/v1`;

function streamEvent(event) {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

let availableTools = [];

async function streamChatViaAiSdk(endpointUrl, modelId, messages) {
  const aiModulePath = resolveFirstAvailableModule('ai');
  const openaiModulePath = resolveFirstAvailableModule('@ai-sdk/openai');

  const { streamText } = await import(pathToFileURL(aiModulePath).toString());
  const { createOpenAI } = await import(pathToFileURL(openaiModulePath).toString());

  const provider = createOpenAI({
    baseURL: toOpenAICompatibleBaseUrl(endpointUrl),
    apiKey: process.env.OLLAMA_API_KEY || 'ollama',
  });

  streamEvent({ type: 'assistant_response_start' });

  const result = streamText({
    model: provider(modelId),
    messages: messages.map(message => ({
      role: message.role,
      content: typeof message.content === 'string' ? message.content : String(message.content ?? ''),
    })),
  });

  for await (const textChunk of result.textStream) {
    if (textChunk) {
      streamEvent({ type: 'assistant_response_chunk', chunk: textChunk });
    }
  }

  streamEvent({ type: 'assistant_response_stop' });
}

async function streamChat(endpointUrl, modelId, messages) {
  if (AI_SDK_MODE && availableTools.length === 0) {
    try {
      await streamChatViaAiSdk(endpointUrl, modelId, messages);
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      streamEvent({
        type: 'warn',
        message: `AI SDK path failed, falling back to direct Ollama API: ${message}`,
      });
    }
  }

  const url = `${endpointUrl}/api/chat`;

  const ollamaTools = availableTools.map(tool => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  }));

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: modelId,
        messages,
        stream: true,
        ...(ollamaTools.length > 0 ? { tools: ollamaTools } : {}),
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      streamEvent({ type: 'error', message: `Ollama API error: ${response.status} ${errorText}` });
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
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (!line.trim()) continue;

        try {
          const chunk = JSON.parse(line);

          if (chunk.message?.content) {
            streamEvent({ type: 'assistant_response_chunk', chunk: chunk.message.content });
          }

          if (Array.isArray(chunk.message?.tool_calls) && chunk.message.tool_calls.length > 0) {
            for (const toolCall of chunk.message.tool_calls) {
              streamEvent({
                type: 'tool_start',
                data: {
                  id: toolCall.id || `tool_${Date.now()}`,
                  toolName: toolCall.function?.name,
                  arguments: toolCall.function?.arguments || {},
                },
              });
            }
          }

          if (chunk.done) {
            streamEvent({ type: 'assistant_response_stop' });
          }
        } catch {
          // Ignore malformed chunk lines.
        }
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    streamEvent({ type: 'error', message: `Failed to connect to Ollama: ${message}` });
  }
}

async function main() {
  const [endpointUrl, modelId] = process.argv.slice(2);
  if (!endpointUrl || !modelId) {
    console.error('Usage: ollama-bridge.mjs <endpointUrl> <modelId>');
    process.exit(1);
  }

  try {
    const tagsResponse = await fetch(`${endpointUrl}/api/tags`);
    if (!tagsResponse.ok) {
      streamEvent({
        type: 'error',
        message: `Cannot connect to Ollama at ${endpointUrl}: ${tagsResponse.status}`,
      });
      process.exit(1);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    streamEvent({ type: 'error', message: `Cannot connect to Ollama at ${endpointUrl}: ${message}` });
    process.exit(1);
  }

  streamEvent({
    type: 'init',
    message: `Connected to Ollama at ${endpointUrl}, using model ${modelId}`,
  });

  const conversationHistory = [];
  let lineBuffer = '';
  let pending = Promise.resolve();

  async function processLine(line) {
    if (!line.trim()) return;

    try {
      const input = JSON.parse(line);
      let handled = false;

      if (Array.isArray(input.tools)) {
        availableTools = input.tools;
        streamEvent({ type: 'tools_loaded', count: availableTools.length });
      }

      if (input.type === 'set_tools' && Array.isArray(input.tools)) {
        availableTools = input.tools;
        streamEvent({ type: 'tools_loaded', count: availableTools.length });
        return;
      }

      if (input.type === 'tool_result') {
        handled = true;
        conversationHistory.push({
          role: 'tool',
          name: input.toolName,
          content: JSON.stringify(input.result ?? {}),
          ...(input.toolCallId ? { tool_call_id: input.toolCallId } : {}),
        });
        await streamChat(endpointUrl, modelId, conversationHistory);
        return;
      }

      if (input.role && input.content) {
        handled = true;
        conversationHistory.push(input);
      } else if (input.prompt) {
        handled = true;
        conversationHistory.push({ role: 'user', content: input.prompt });
      } else if (typeof input === 'string') {
        handled = true;
        conversationHistory.push({ role: 'user', content: input });
      } else if (input.message) {
        handled = true;
        conversationHistory.push({ role: 'user', content: input.message });
      } else if (Array.isArray(input.messages)) {
        handled = true;
        for (const msg of input.messages) {
          if (msg && typeof msg.role === 'string' && typeof msg.content === 'string') {
            conversationHistory.push({
              role: msg.role,
              content: msg.content,
            });
          }
        }
      }

      if (!handled) {
        conversationHistory.push({
          role: 'user',
          content: JSON.stringify(input),
        });
      }
    } catch {
      conversationHistory.push({ role: 'user', content: line.trim() });
    }

    await streamChat(endpointUrl, modelId, conversationHistory);
  }

  const enqueueLine = line => {
    const trimmed = line.trim();
    if (!trimmed) {
      return;
    }
    pending = pending
      .then(() => processLine(trimmed))
      .catch(error => {
        const message = error instanceof Error ? error.message : String(error);
        streamEvent({ type: 'error', message: `Failed to process stdin payload: ${message}` });
      });
  };

  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    lineBuffer += chunk;
    const lines = lineBuffer.split(/\r?\n/);
    lineBuffer = lines.pop() || '';
    for (const line of lines) {
      enqueueLine(line);
    }
  });

  process.stdin.on('end', () => {
    if (lineBuffer.trim()) {
      enqueueLine(lineBuffer);
      lineBuffer = '';
    }
    void pending.finally(() => process.exit(0));
  });
}

void main();
