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
  it('replays the previous read in unchanged previews and replaces it when new output arrives', async () => {
    const tool = new ViewTerminalTool();
    jest
      .spyOn(tool as any, 'finalizeTerminalResult')
      .mockImplementation(async (result: any) => result);
    const terminalService = {
      getTerminalBacklog: jest.fn().mockReturnValue(''),
      getTerminalBacklogSnapshot: jest.fn().mockResolvedValue(''),
    };
    const session: any = {
      sessionId: 'session-1',
      windowId: 'terminal-1',
      workingDirectory: '/tmp',
      isActive: true,
      headless: true,
      executionMode: 'unrestricted',
      eventHistory: [{ type: 'output', text: 'Build started' }],
      commandHistory: [{ command: 'build', output: 'Build started' }],
      activeCommandEntryId: 'build',
    };
    const read = () =>
      (tool as any).captureTerminalOutput(
        terminalService,
        session,
        'session-1',
        'terminal-1',
        'Reading output',
      );
    const first = await read();
    for (let index = 0; index < 2; index += 1) {
      const unchanged = await read();
      expect(unchanged._meta.newBytes).toBe(0);
      expect(unchanged._meta.result).toMatchObject({
        output: first._meta.result.output,
        outputUnchanged: true,
        processStatus: 'running',
      });
      expect(unchanged.content[0].text).toContain('No new terminal output');
    }
    session.eventHistory.push({ type: 'output', text: 'Build finished' });
    session.activeCommandEntryId = null;
    const finished = await read();
    expect(finished._meta.result.output).toBe('Build finished');
    expect(finished._meta.result.outputUnchanged).not.toBe(true);
    expect((await read())._meta.result).toMatchObject({
      output: 'Build finished',
      outputUnchanged: true,
      processStatus: 'idle',
    });
    const otherSession = {
      ...session,
      windowId: 'terminal-2',
      lastViewOutput: undefined,
    };
    const other = await (tool as any).captureTerminalOutput(
      terminalService,
      otherSession,
      'session-1',
      'terminal-2',
      'Reading output',
    );
    expect(other._meta.result.output).toBe('');
  });

  it('retains a bounded persisted-backlog read without repeatedly replaying it as new output', async () => {
    const tool = new ViewTerminalTool();
    jest
      .spyOn(tool as any, 'finalizeTerminalResult')
      .mockImplementation(async (result: any) => result);
    const terminalService = {
      getTerminalBacklog: jest.fn().mockReturnValue('old output\n' + 'x'.repeat(100_000)),
      getTerminalBacklogSnapshot: jest.fn(),
    };
    const session: any = {
      sessionId: 'session-1',
      windowId: 'terminal-1',
      workingDirectory: '/tmp',
      isActive: true,
      headless: true,
      eventHistory: [],
      commandHistory: [],
    };
    const read = () =>
      (tool as any).captureTerminalOutput(
        terminalService,
        session,
        'session-1',
        'terminal-1',
        'Reading output',
      );
    const first = await read();
    expect(first._meta.result.output.length).toBeLessThan(100_000);
    expect((await read())._meta.result).toMatchObject({
      output: first._meta.result.output,
      outputUnchanged: true,
    });
    expect(terminalService.getTerminalBacklog).toHaveBeenCalledTimes(1);
  });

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
      'Reading validation output',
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
