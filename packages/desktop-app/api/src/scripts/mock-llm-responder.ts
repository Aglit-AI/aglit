#!/usr/bin/env node
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as readline from 'readline';
import { readAllSessionTimelineEntries } from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';

// A script that mocks an LLM provider by replaying a session from a log file.

type ConversationEntry = {
  role: 'user' | 'assistant' | 'tool';
  content: string | object;
  tool_name?: string;
  tool_use_id?: string;
  is_error?: boolean;
};

function streamEvent(event: object) {
  process.stdout.write(JSON.stringify(event) + '\n');
}

async function findSessionPath(sessionId: string): Promise<string | null> {
  const agentsPath = path.join(os.homedir(), '.aglit-ai', 'agents');
  if (!fs.existsSync(agentsPath)) {
    return null;
  }

  const agentDirs = fs.readdirSync(agentsPath);
  for (const agentId of agentDirs) {
    const sessionPath = path.join(agentsPath, agentId, 'sessions', sessionId);
    if (fs.existsSync(sessionPath)) {
      return sessionPath;
    }
  }

  return null;
}

async function main() {
  const [sessionId] = process.argv.slice(2);

  if (!sessionId) {
    console.error('Usage: mock-llm-responder.ts <sessionId>');
    process.exit(1);
  }

  const sessionPath = await findSessionPath(sessionId);

  if (!sessionPath) {
    streamEvent({ type: 'error', message: `Session timeline not found for session ${sessionId}` });
    process.exit(1);
  }

  const conversation = readAllSessionTimelineEntries(sessionPath) as ConversationEntry[];

  const assistantAndToolMessages = conversation.filter(
    entry => entry.role === 'assistant' || entry.role === 'tool'
  );

  let currentMessageIndex = 0;

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false,
  });

  rl.on('line', async () => {
    const entry = assistantAndToolMessages[currentMessageIndex];
    currentMessageIndex++;

    if (entry.role === 'assistant') {
      streamEvent({ type: 'assistant_response_start' });
      const response = entry.content as string;
      for (const char of response) {
        streamEvent({ type: 'assistant_response_chunk', chunk: char });
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      streamEvent({ type: 'assistant_response_stop' });
    } else if (entry.role === 'tool') {
      const toolStartEvent = {
        type: 'tool_start',
        data: {
          id: entry.tool_use_id,
          toolName: entry.tool_name,
          arguments: (entry as any).arguments,
        },
      };
      streamEvent(toolStartEvent);

      await new Promise(resolve => setTimeout(resolve, 100)); // Simulate tool execution time

      const toolCompleteEvent = {
        type: 'tool_complete',
        data: {
          id: entry.tool_use_id,
          toolName: entry.tool_name,
          result: entry.content,
          isError: entry.is_error,
        },
      };
      streamEvent(toolCompleteEvent);
    }
  });
}

main();
