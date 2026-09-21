const { ReadableStream } = require('node:stream/web');
const { MessageChannel, MessagePort } = require('node:worker_threads');

if (!(global as any).ReadableStream) {
  (global as any).ReadableStream = ReadableStream;
}
if (!(global as any).MessagePort) {
  (global as any).MessagePort = MessagePort;
}
if (!(global as any).MessageChannel) {
  (global as any).MessageChannel = MessageChannel;
}

import { ViewTerminalTool } from './view-terminal';

describe('ViewTerminalTool', () => {
  it('prefers the persisted backlog on first idle view when events only contain echoed input', async () => {
    const tool = new ViewTerminalTool();
    jest
      .spyOn(tool as any, 'finalizeTerminalResult')
      .mockImplementation(async (baseResult: any) => baseResult);

    const terminalService = {
      getTerminalBacklog: jest.fn().mockReturnValue(`
> pnpm test
✔ lists seeded inbox threads
✔ creates and sends a draft
ℹ pass 4
> pnpm typecheck
> node scripts/local-validation.mjs
{
  "ok": true,
  "proofPath": "/tmp/local-validation.json"
}
      `),
      getTerminalBacklogSnapshot: jest.fn(),
    };

    const session: any = {
      sessionId: 'session-1',
      windowId: 'terminal-1',
      workingDirectory: '/tmp',
      isActive: true,
      headless: true,
      executionMode: 'unrestricted',
      lastDeliveredEventIndex: 0,
      lastDeliveredCommandIndex: 0,
      eventHistory: [
        {
          type: 'command_input',
          text: 'pnpm test\npnpm typecheck\nnode scripts/local-validation.mjs\n',
        },
      ],
      commandHistory: [
        {
          command: 'pnpm test',
          output: 'pnpm test',
          exitCode: null,
        },
      ],
      activeCommandEntryId: null,
      alternateScreenActive: false,
      terminalTitle: 'gmail-rl-4',
      agentId: 'agent-1',
    };

    const result = await (tool as any).captureTerminalOutput(
      terminalService,
      session,
      'session-1',
      'terminal-1',
      'Reading validation output'
    );

    const payload = JSON.parse(result.content[0].text);
    expect(payload.outputSource).toBe('backlog');
    expect(payload.output).toContain('pass 4');
    expect(payload.output).toContain('"ok": true');
    expect(result._meta.result).toMatchObject({
      windowId: 'terminal-1',
      workingDirectory: '/tmp',
      outputSource: 'backlog',
    });
    expect(result._meta.result.output).toContain('pass 4');
  });
});
