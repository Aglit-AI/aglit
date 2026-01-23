#!/usr/bin/env -S tsx
import readline from 'node:readline';

import { createChat } from './provider';
import type { CreateChatRequest } from './types';

const parseArgs = (argv: string[]) => {
  const args = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const value = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : '';
      args.set(token, value);
      if (value) i += 1;
    }
  }
  return args;
};

const args = parseArgs(process.argv.slice(2));
const providerOverride = args.get('--provider');

const writeEvent = (event: unknown) => {
  process.stdout.write(`${JSON.stringify(event)}\n`);
};

const handleRequest = async (line: string) => {
  if (!line.trim()) return;
  let request: CreateChatRequest | null = null;
  try {
    request = JSON.parse(line) as CreateChatRequest;
  } catch (error) {
    writeEvent({
      type: 'thought',
      text: `Invalid JSON request: ${error instanceof Error ? error.message : String(error)}`,
    });
    return;
  }

  for await (const event of createChat(request, providerOverride)) {
    writeEvent(event);
  }
};

const rl = readline.createInterface({ input: process.stdin });
let pending = Promise.resolve();

rl.on('line', line => {
  pending = pending
    .then(() => handleRequest(line))
    .catch(error => {
      writeEvent({
        type: 'thought',
        text: `Provider error: ${error instanceof Error ? error.message : String(error)}`,
      });
    });
});

rl.on('close', () => {
  pending.catch(() => undefined);
});
