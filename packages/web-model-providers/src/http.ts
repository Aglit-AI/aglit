#!/usr/bin/env -S tsx
import http from 'node:http';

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
const port =
  Number.parseInt(args.get('--port') || '', 10) ||
  Number.parseInt(process.env.PROVIDER_SPI_PORT || '', 10) ||
  8089;

const readBody = async (req: http.IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf-8');
};

const server = http.createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/createChat') {
    res.statusCode = 404;
    res.end();
    return;
  }

  let payload: CreateChatRequest | null = null;
  try {
    const body = await readBody(req);
    payload = JSON.parse(body) as CreateChatRequest;
  } catch (error) {
    res.statusCode = 400;
    res.end(`Invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });

  for await (const event of createChat(payload, providerOverride)) {
    res.write('event: message\n');
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  }

  res.end();
});

server.listen(port, () => {
  console.error(`[web-model-providers] HTTP SPI listening on http://localhost:${port}`);
});
