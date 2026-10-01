/** @jest-environment node */
import 'reflect-metadata';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { once } from 'events';
import { DurablePendingUserMessageStore } from '../chat/pending-user-message-service';
import { codexNativeGuardManifest } from './codex-native-hooks';
import { spawnCodexNativeInvocation } from './codex-native-invocation';

it('the bundled native provider sends full follow-ups as user input and persists their client identity', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-native-provider-'));
  const home = path.join(dir, 'codex');
  fs.mkdirSync(home);
  const mailbox = new DurablePendingUserMessageStore(path.join(dir, 'outbox'));
  mailbox.setNativeUserInput('mike', true);
  const original =
    "Make sure the task rehaul also makes it easy to initalizeProject instead of intialize task btw. Ideally there's ana ction to also mark as subtask. Though just curious-- is it doing it on the p1_employee or p1_task tool...? Or both?";
  const second =
    'A lot of p1_employee use for delegation should have its own service on top of the task service. ' +
    '全文🙂'.repeat(10_000) +
    ' FINAL USER WORDS';
  const requests: any[] = [];
  const sockets = new Set<import('net').Socket>();
  const responses = new Set<http.ServerResponse>();
  let handle: ReturnType<typeof spawnCodexNativeInvocation> | null = null;
  const complete = (
    response: http.ServerResponse,
    text: string,
    tool: boolean | number = false
  ) => {
    const item =
      tool === 2
        ? {
            id: 'command_fixture',
            type: 'function_call',
            call_id: 'command_call_fixture',
            name: 'exec_command',
            namespace: 'functions',
            arguments: JSON.stringify({ cmd: 'printf NATIVE_GUARD_MUST_BLOCK' }),
          }
        : tool
          ? {
              id: 'exec_fixture',
              type: 'custom_tool_call',
              call_id: 'call_fixture',
              name: 'exec',
              namespace: 'functions',
              input:
                'text(' +
                JSON.stringify('h'.repeat(450 - (original.indexOf('instead') + 5)) + original) +
                '.slice(0,450));',
            }
          : {
              id: 'msg_' + requests.length,
              type: 'message',
              role: 'assistant',
              phase: 'final_answer',
              content: [{ type: 'output_text', text, annotations: [] }],
            };
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write(
      'data: ' +
        JSON.stringify({
          type: 'response.output_item.done',
          output_index: 0,
          item,
        }) +
        '\n\n'
    );
    response.end(
      'data: ' +
        JSON.stringify({
          type: 'response.completed',
          response: {
            id: 'resp_' + requests.length,
            object: 'response',
            status: 'completed',
            output: [item],
            usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
          },
        }) +
        '\n\n'
    );
  };
  const server = http.createServer((request, response) => {
    responses.add(response);
    let body = '';
    request.setEncoding('utf8');
    request.on('data', chunk => {
      body += chunk;
    });
    request.on('end', () => {
      if (request.method !== 'POST') {
        response.writeHead(404);
        response.end();
        return;
      }
      requests.push(JSON.parse(body));
      if (requests.length === 1) {
        mailbox.queue('mike', { message: original, idempotencyKey: 'allen-1', queuedAt: 1 });
        mailbox.queue('mike', { message: second, idempotencyKey: 'allen-2', queuedAt: 2 });
        // Keep inference active while the native interface accepts the barge-in.
        setTimeout(() => complete(response, 'Preceding response', true), 250);
      } else if (requests.length === 2) complete(response, 'Guard check', 2);
      else complete(response, 'Follow-ups received.');
    });
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as import('net').AddressInfo).port;
    const guardPath = path.join(home, 'guard.cjs');
    const guardMarker = path.join(home, 'guard-called.txt');
    fs.writeFileSync(
      guardPath,
      'require("fs").writeFileSync(' +
        JSON.stringify(guardMarker) +
        ', "called");' +
        'process.stderr.write("Blocked by test guard");process.exit(2);'
    );
    fs.writeFileSync(
      path.join(home, 'config.toml'),
      'model="gpt-6.1-sol"\nmodel_provider="fixture"\n' +
        '[features]\nmulti_agent=false\n' +
        '[model_providers.fixture]\nname="fixture"\n' +
        'base_url="http://127.0.0.1:' +
        port +
        '"\nwire_api="responses"\n'
    );
    const guard = {
      manifestPath: path.join(home, 'hooks.json'),
      command: '"' + process.execPath + '" "' + guardPath + '"',
      matcher: '^Bash$',
    };
    fs.writeFileSync(guard.manifestPath, codexNativeGuardManifest(guard));
    const cli = path.join(process.cwd(), 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    expect(fs.existsSync(cli)).toBe(true);
    handle = spawnCodexNativeInvocation({
      command: process.execPath,
      args: [
        cli,
        'app-server',
        '--stdio',
        '-c',
        'features.hooks=true',
        '-c',
        'features.shell_tool=true',
      ],
      guard,
      env: { ...process.env, CODEX_HOME: home },
      cwd: home,
      sessionId: 'mike',
      input: { prompt: 'Continue existing task.' },
      mailbox,
      displayCommand: 'isolated native provider fixture',
      cleanupFn: async () => {},
      terminateFn: async () => {},
    });
    const events: any[] = [];
    let diagnostics = '';
    handle.stdout.on('data', line => {
      events.push(JSON.parse(String(line)));
    });
    handle.stderr.on('data', line => {
      diagnostics += String(line);
    });
    const exit = new Promise<number | null>((resolve, reject) => {
      handle!.onExit(code => resolve(code));
      handle!.onError(reject);
    });
    const code = await exit;
    expect({ code, errors: events.filter(event => event.type === 'turn.failed') }).toEqual({
      code: 0,
      errors: [],
    });
    expect(requests.length).toBeGreaterThanOrEqual(2);
    const userTexts = requests
      .at(-1)
      .input.filter((item: any) => item.role === 'user')
      .flatMap((item: any) => item.content)
      .filter((block: any) => block.type === 'input_text')
      .map((block: any) => block.text);
    expect(userTexts.filter((text: string) => text === original)).toHaveLength(1);
    expect(userTexts.filter((text: string) => text === second)).toHaveLength(1);
    const outputs = requests
      .at(-1)
      .input.filter(
        (item: any) =>
          item.type === 'custom_tool_call_output' || item.type === 'function_call_output'
      )
      .map((item: any) => JSON.stringify(item.output));
    expect(
      outputs.some((output: string) => output.includes('inste') && !output.includes('Or both?'))
    ).toBe(true);
    expect(fs.existsSync(guardMarker)).toBe(true);
    expect(outputs.some((output: string) => output.includes('Blocked by test guard'))).toBe(true);
    expect(mailbox.hasPending('mike')).toBe(false);
    expect(diagnostics).not.toContain('Native user-message content mismatch');
    // Native persisted records are independent of the agent's tool-output representation.
    const nativeDir = path.join(home, 'sessions');
    const findRollouts = (dir: string): string[] =>
      fs
        .readdirSync(dir, { withFileTypes: true })
        .flatMap(entry =>
          entry.isDirectory()
            ? findRollouts(path.join(dir, entry.name))
            : entry.name.endsWith('.jsonl')
              ? [path.join(dir, entry.name)]
              : []
        );
    const nativeRecords = findRollouts(nativeDir).flatMap(file =>
      fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line))
    );
    const persistedUsers = nativeRecords
      .filter(record => record.type === 'response_item' && record.payload?.role === 'user')
      .flatMap(record => record.payload.content);
    expect(persistedUsers.some(block => block.text === original)).toBe(true);
    expect(persistedUsers.some(block => block.text === second)).toBe(true);
  } finally {
    if (handle) await handle.kill('SIGTERM');
    for (const response of responses) response.destroy();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}, 30_000);
