/** @jest-environment node */
import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import readline from 'readline';
import { nativeUserHistory } from './codex-native-user-history';

it('the bundled native rollout boundary survives restart and excludes old user input', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'native-cursor-fixture-'));
  const sockets = new Set<import('net').Socket>();
  const responses = new Set<http.ServerResponse>();
  const server = http.createServer((request, response) => {
    // A synthetic endpoint emits fixed text; it performs no model inference.
    responses.add(response);
    request.resume();
    request.on('end', () =>
      setTimeout(() => {
        const item = {
          id: 'fixture-output',
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Synthetic response', annotations: [] }],
        };
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write(
          'data: ' +
            JSON.stringify({ type: 'response.output_item.done', output_index: 0, item }) +
            '\n\n'
        );
        response.end(
          'data: ' +
            JSON.stringify({
              type: 'response.completed',
              response: {
                id: 'fixture-response',
                object: 'response',
                status: 'completed',
                output: [item],
                usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
              },
            }) +
            '\n\n'
        );
      }, 500)
    );
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  let child: ChildProcessWithoutNullStreams | undefined;
  let close: Promise<unknown> | undefined;
  let nextId = 0;
  const pending = new Map<
    number,
    { resolve: (value: any) => void; reject: (error: Error) => void }
  >();
  const events: any[] = [];
  let diagnostics = '';
  const start = () => {
    child = spawn(
      process.execPath,
      [
        process.env.AGLIT_CODEX_PROTOCOL_TEST_BINARY ||
          path.join(process.cwd(), 'node_modules/@openai/codex/bin/codex.js'),
        'app-server',
        '--stdio',
      ],
      { cwd: root, env: { ...process.env, CODEX_HOME: root } }
    );
    close = new Promise(resolve => child!.once('close', resolve));
    child.stderr.on('data', data => {
      diagnostics += String(data);
    });
    readline.createInterface({ input: child.stdout }).on('line', line => {
      const message = JSON.parse(line);
      if (pending.has(message.id)) {
        const request = pending.get(message.id)!;
        pending.delete(message.id);
        if (message.error) request.reject(new Error(JSON.stringify(message.error)));
        else request.resolve(message.result);
      } else events.push(message);
    });
  };
  const rpc = (method: string, params: unknown): Promise<any> => {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Timeout: ' + method + diagnostics));
      }, 5000);
      pending.set(id, {
        resolve: value => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: error => {
          clearTimeout(timer);
          reject(error);
        },
      });
      child!.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });
  };
  const initialize = async () => {
    await rpc('initialize', {
      clientInfo: { name: 'cursor_fixture', version: '1' },
      capabilities: { experimentalApi: true },
    });
    child!.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
  };
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    fs.writeFileSync(
      path.join(root, 'config.toml'),
      'model="gpt-6.1-sol"\nmodel_provider="fixture"\n[model_providers.fixture]\nname="fixture"\nbase_url="http://127.0.0.1:' +
        (server.address() as import('net').AddressInfo).port +
        '"\nwire_api="responses"\n'
    );
    start();
    await initialize();
    const { thread } = await rpc('thread/start', {});
    const { turn } = await rpc('turn/start', {
      threadId: thread.id,
      input: [{ type: 'text', text: 'Synthetic initial input', text_elements: [] }],
    });
    const initialDeadline = Date.now() + 5000;
    while (true) {
      await nativeUserHistory.capture(thread.id, thread.path);
      const persisted = await nativeUserHistory.read(
        thread.id,
        thread.path,
        undefined,
        undefined,
        () => false
      );
      if (
        persisted.data.some(
          (entry: any) => entry.item.content?.[0]?.text === 'Synthetic initial input'
        )
      )
        break;
      if (Date.now() > initialDeadline) throw new Error('Initial native user item did not flush');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const latest = await nativeUserHistory.capture(thread.id, thread.path);
    await rpc('turn/steer', {
      threadId: thread.id,
      expectedTurnId: turn.id,
      clientUserMessageId: 'cursor-user',
      input: [{ type: 'text', text: 'Synthetic follow-up 全文🙂', text_elements: [] }],
    });
    const deadline = Date.now() + 5000;
    while (
      !events.some(
        event => event.method === 'item/completed' && event.params?.item?.clientId === 'cursor-user'
      )
    ) {
      if (Date.now() > deadline)
        throw new Error('Native user persistence not observed: ' + diagnostics);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    child!.kill('SIGTERM');
    await close;
    start();
    await initialize();
    const resumed = await rpc('thread/resume', { threadId: thread.id, excludeTurns: true });
    const recovered = await nativeUserHistory.read(
      thread.id,
      resumed.thread.path,
      latest.cursor!,
      latest,
      () => false
    );
    const users = recovered.data.map((entry: any) => entry.item);
    expect(users).toHaveLength(1);
    expect(users[0].content).toEqual([
      { type: 'text', text: 'Synthetic follow-up 全文🙂', text_elements: [] },
    ]);
    expect(recovered.nextCursor).toBeNull();
  } finally {
    child?.kill('SIGTERM');
    await close;
    for (const response of responses) response.destroy();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 20000);
