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

import { QueryTool, trimQueryOutputForResponse, validateReadOnlyCommand } from './query-tool';

async function withPatchedPlatform<T>(platform: NodeJS.Platform, fn: () => Promise<T>): Promise<T> {
  const originalPlatform = process.platform;
  Object.defineProperty(process, 'platform', { value: platform });
  try {
    return await fn();
  } finally {
    Object.defineProperty(process, 'platform', { value: originalPlatform });
  }
}

describe('validateReadOnlyCommand', () => {
  it('allows Windows dir listing commands', () => {
    const result = validateReadOnlyCommand('dir /s /b *deploy*');
    expect(result.valid).toBe(true);
  });

  it('allows Windows findstr search commands', () => {
    const result = validateReadOnlyCommand('findstr /i deploy *.log');
    expect(result.valid).toBe(true);
  });

  it('allows where as read-only file info command', () => {
    const result = validateReadOnlyCommand('where git');
    expect(result.valid).toBe(true);
  });

  it('allows git commands with global no-pager flag', () => {
    const result = validateReadOnlyCommand('git --no-pager log -n 5');
    expect(result.valid).toBe(true);
  });

  it('allows env-prefixed git commands with global flags', () => {
    const result = validateReadOnlyCommand('env GIT_PAGER=cat git --no-pager log -n 5');
    expect(result.valid).toBe(true);
  });

  it('allows git commands with -C path global flag', () => {
    const result = validateReadOnlyCommand('git -C ~/Projects/aglit-ai status --short');
    expect(result.valid).toBe(true);
  });

  it('allows safe cd-prefix chaining for read-only git commands', () => {
    const result = validateReadOnlyCommand('cd ~/Projects/aglit-ai && git status');
    expect(result.valid).toBe(true);
  });

  it('allows read-only && chains without cd prefix', () => {
    const result = validateReadOnlyCommand('git status --short && git log -n 5 --oneline');
    expect(result.valid).toBe(true);
  });

  it('allows read-only semicolon chains without cd prefix', () => {
    const result = validateReadOnlyCommand('git status --short; git log -n 5 --oneline');
    expect(result.valid).toBe(true);
  });

  it('rejects && chains containing non-read-only commands', () => {
    const result = validateReadOnlyCommand('git status && rm -rf /tmp/demo');
    expect(result.valid).toBe(false);
    expect(result.reason).toContain('not a read-only command');
  });

  it('rejects semicolon chains containing non-read-only commands', () => {
    const result = validateReadOnlyCommand('git status; rm -rf /tmp/demo');
    expect(result.valid).toBe(false);
    expect(result.reason).toContain('not a read-only command');
  });

  it('rejects invalid && chain syntax', () => {
    const result = validateReadOnlyCommand('git status && && git log -n 1');
    expect(result.valid).toBe(false);
    expect(result.reason).toContain('Invalid command chaining syntax');
  });

  it('rejects unsafe cd-prefix command substitution', () => {
    const result = validateReadOnlyCommand('cd $(pwd) && git status');
    expect(result.valid).toBe(false);
    expect(result.reason).toContain('Unsafe cd prefix');
  });

  it('rejects dangerous command chaining', () => {
    const result = validateReadOnlyCommand('dir && del /q deploy.log');
    expect(result.valid).toBe(false);
  });

  it('allows rg alternation patterns that include quoted pipes', () => {
    const result = validateReadOnlyCommand(
      'rg "chat\\.create|provider_error|server_error" packages -g"*.ts" -g"*.js"'
    );
    expect(result.valid).toBe(true);
  });

  it('allows quoted pipes while still validating real pipeline commands', () => {
    const result = validateReadOnlyCommand(
      'rg "chat\\.create|provider_error" packages -g"*.ts" | head -n 20'
    );
    expect(result.valid).toBe(true);
  });

  it('allows sed when used without in-place edits', () => {
    const result = validateReadOnlyCommand('sed -n "1,20p" packages/desktop-app/api/src/server.ts');
    expect(result.valid).toBe(true);
  });

  it('allows process diagnostics that are read-only', () => {
    expect(
      validateReadOnlyCommand('ps -Ao pid,pcpu,pmem,comm,args | sort -k2 -nr | head -25').valid
    ).toBe(true);
    expect(validateReadOnlyCommand('pgrep -af "rg --line-number" | head -n 20').valid).toBe(true);
  });

  it('allows constrained xargs read-only commands', () => {
    const result = validateReadOnlyCommand(
      'find "/tmp" -maxdepth 1 -type f -print0 | xargs -0 stat'
    );
    expect(result.valid).toBe(true);
  });

  it('rejects unconstrained xargs commands', () => {
    const result = validateReadOnlyCommand('find "/tmp" -type f -print0 | xargs -0 rm');
    expect(result.valid).toBe(false);
    expect(result.reason).toContain('xargs is only allowed');
  });

  it('rejects recursive grep in query mode', () => {
    const result = validateReadOnlyCommand('grep -RIn "needle" /Users/admin/Projects/aglit-ai');
    expect(result.valid).toBe(false);
    expect(result.reason).toContain('Recursive grep is not allowed');
  });

  it('allows bounded ripgrep search in query mode', () => {
    const result = validateReadOnlyCommand(
      'rg -n -m 100 "needle" /Users/admin/Projects/aglit-ai/packages'
    );
    expect(result.valid).toBe(true);
  });

  it('rejects direct unbounded grep over Aglit app logs', () => {
    const result = validateReadOnlyCommand(
      'egrep -in "error|failed" "/Users/admin/Library/Application Support/Aglit AI/logs/mcp-stdio.log"'
    );
    expect(result.valid).toBe(false);
    expect(result.reason).toContain('Direct grep over Aglit app logs must be bounded');
  });

  it('allows tail-bounded log search with ripgrep', () => {
    const result = validateReadOnlyCommand(
      'tail -n 20000 "/Users/admin/Library/Application Support/Aglit AI/logs/mcp-stdio.log" | rg -n -m 100 "error|failed"'
    );
    expect(result.valid).toBe(true);
  });

  it('rejects sed with in-place edits', () => {
    const result = validateReadOnlyCommand('sed -i "" "s/foo/bar/g" package.json');
    expect(result.valid).toBe(false);
    expect(result.reason).toContain('sed with -i');
  });
});

describe('trimQueryOutputForResponse', () => {
  it('keeps small query results unchanged', () => {
    expect(trimQueryOutputForResponse('small output')).toEqual({
      output: 'small output',
      truncated: false,
      originalLength: 12,
    });
  });

  it('bounds large query results while preserving their head and tail', () => {
    const input = `HEADER\n${'x'.repeat(24_000)}\nTRAILER`;
    const result = trimQueryOutputForResponse(input);

    expect(result.truncated).toBe(true);
    expect(result.originalLength).toBe(input.length);
    expect(result.output.length).toBeLessThanOrEqual(16_000);
    expect(result.output).toContain('HEADER');
    expect(result.output).toContain('TRAILER');
    expect(result.output).toContain('open terminal history for the complete output');
  });
});

describe('QueryTool backlog fallback', () => {
  const makeTerminalService = (options?: {
    output?: string;
    backlog?: string;
    history?: Array<Record<string, unknown>>;
    latestTerminalId?: string;
    activeCommandEntryId?: string | null;
  }) =>
    ({
      getLatestTerminalId: jest.fn().mockReturnValue(options?.latestTerminalId),
      generateTerminalId: jest.fn().mockReturnValue('terminal-generated'),
      getSession: jest.fn().mockImplementation(() => ({
        isActive: true,
        headless: true,
        agentId: 'agent-1',
        activeCommandEntryId: options?.activeCommandEntryId ?? null,
      })),
      getSessionHistory: jest.fn().mockImplementation(() => options?.history ?? []),
      sendInput: jest.fn().mockResolvedValue({
        output: options?.output ?? '',
        duration: 12,
      }),
      executeCommandInTerminal: jest.fn().mockResolvedValue({
        success: true,
        output: options?.output ?? '',
        error: '',
        exitCode: 0,
        duration: 12,
      }),
      assertSessionCommandAllowed: jest.fn(),
      getTerminalBacklogSnapshot: jest
        .fn()
        .mockResolvedValue(options?.backlog ?? 'prompt> echo "fallback"\nfallback\nprompt>'),
    }) as any;

  it('uses terminal backlog when query output is empty', async () => {
    const tool = new QueryTool();
    const terminalService = makeTerminalService({ output: '' });

    const result = await tool.execute(
      terminalService,
      {
        command: 'echo "fallback"',
        windowId: 'terminal-1',
      },
      {
        sessionId: 'session-1',
        agentId: 'agent-1',
      } as any
    );

    const text = (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
    expect(text).toContain('Output (from terminal backlog)');
    expect(text).toContain('fallback');
    expect(result._meta?.outputFromBacklogFallback).toBe(true);
    expect(result._meta?.result?.output).toContain('fallback');
    if (process.platform !== 'win32') {
      expect(terminalService.sendInput).toHaveBeenCalledWith(
        'terminal-1',
        expect.stringContaining('env PAGER=cat GIT_PAGER=cat LESS=FRX echo "fallback"'),
        true,
        'session-1'
      );
      expect(result._meta?.commandForExecution).toContain(
        'env PAGER=cat GIT_PAGER=cat LESS=FRX echo "fallback"'
      );
      expect(result._meta?.terminalSelectionMode).toBe('reuse');
    }
  });

  it('scopes backlog fallback output to the latest command results', async () => {
    const tool = new QueryTool();
    const command = 'rg -n "LinkedIn|linkedin|oauth" packages';
    const commandForExecution =
      process.platform === 'win32' ? command : `env PAGER=cat GIT_PAGER=cat LESS=FRX ${command}`;
    const terminalService = makeTerminalService({
      output: '',
      backlog: [
        'older unrelated line',
        commandForExecution,
        'packages/default-workspace/src/tools/custom_web_linkedin/spec.openapi.json:4:{',
        'packages/desktop-app/api/src/services/tool/auth/oauth-manager.ts:12:export class OAuthManager {}',
        '➜ repo %',
      ].join('\r\n'),
    });

    const result = await tool.execute(
      terminalService,
      {
        command,
        windowId: 'terminal-backlog-scoped',
      },
      {
        sessionId: 'session-backlog-scoped',
        agentId: 'agent-1',
      } as any
    );

    const text = (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
    expect(text).toContain('custom_web_linkedin/spec.openapi.json');
    expect(text).toContain('oauth-manager.ts');
    expect(text).not.toContain('older unrelated line');
    expect(text).not.toContain(commandForExecution);
    expect(result._meta?.outputFromBacklogFallback).toBe(true);
  });

  it('isolates tracked query fallback from stale pager and previous query output', async () => {
    if (process.platform === 'win32') {
      return;
    }
    const tool = new QueryTool();
    const command = 'printf "current-result\\n"';
    const terminalService = makeTerminalService({ output: '', backlog: '' });
    terminalService.getTerminalBacklogSnapshot = jest.fn().mockImplementation(async () => {
      const input = terminalService.sendInput.mock.calls[0]?.[1] as string;
      const startMarker = input.match(/'(__AGLIT_QUERY_[^']+_START__)'/)?.[1];
      const endMarker = input.match(/'(__AGLIT_QUERY_[^']+_END__)'/)?.[1];
      expect(startMarker).toBeTruthy();
      expect(endMarker).toBeTruthy();
      return [
        'stale pager output',
        '__AGLIT_QUERY_old_START__',
        'old-result',
        '__AGLIT_QUERY_old_END__:0',
        startMarker,
        'current-result',
        `${endMarker}:0`,
        'admin@Dev-Box repo %',
      ].join('\r\n');
    });

    const result = await tool.execute(
      terminalService,
      {
        command,
        windowId: 'terminal-tracked-isolation',
      },
      {
        sessionId: 'session-tracked-isolation',
        agentId: 'agent-1',
      } as any
    );

    const text = (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
    expect(text).toContain('current-result');
    expect(text).not.toContain('old-result');
    expect(text).not.toContain('stale pager output');
    expect(result._meta?.outputFromBacklogFallback).toBe(true);
  });

  it('retries backlog fallback briefly when the first snapshot only contains the echoed command', async () => {
    const tool = new QueryTool();
    const command = 'rg -n "LinkedIn|linkedin|oauth" packages';
    const commandForExecution =
      process.platform === 'win32' ? command : `env PAGER=cat GIT_PAGER=cat LESS=FRX ${command}`;
    const terminalService = makeTerminalService({ output: '', backlog: '' });
    terminalService.getTerminalBacklogSnapshot = jest
      .fn()
      .mockResolvedValueOnce(`${commandForExecution}\r\n`)
      .mockResolvedValueOnce(
        [
          commandForExecution,
          'packages/default-workspace/src/tools/custom_web_linkedin/spec.openapi.json:4:{',
          'packages/desktop-app/api/src/services/tool/auth/oauth-manager.ts:12:export class OAuthManager {}',
          '➜ repo %',
        ].join('\r\n')
      );

    const result = await tool.execute(
      terminalService,
      {
        command,
        windowId: 'terminal-backlog-retry',
      },
      {
        sessionId: 'session-backlog-retry',
        agentId: 'agent-1',
      } as any
    );

    const text = (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
    expect(text).toContain('custom_web_linkedin/spec.openapi.json');
    expect(text).toContain('oauth-manager.ts');
    expect(text).not.toContain(commandForExecution);
    expect(terminalService.getTerminalBacklogSnapshot).toHaveBeenCalledTimes(2);
    expect(result._meta?.outputFromBacklogFallback).toBe(true);
  });

  it('reuses an explicit context terminal for session auditability', async () => {
    const tool = new QueryTool();
    const terminalService = makeTerminalService({ output: 'line-1\r\nline-2\r\n', backlog: '' });

    const result = await tool.execute(
      terminalService,
      {
        command: 'echo "isolated"',
      },
      {
        sessionId: 'session-context-reuse',
        agentId: 'agent-1',
        windowId: 'terminal-context-reuse',
      } as any
    );

    expect(terminalService.generateTerminalId).not.toHaveBeenCalled();
    expect(terminalService.getLatestTerminalId).not.toHaveBeenCalled();
    expect(terminalService.sendInput).toHaveBeenCalledWith(
      'terminal-context-reuse',
      expect.stringContaining('echo "isolated"'),
      true,
      'session-context-reuse'
    );
    expect(terminalService.executeCommandInTerminal).not.toHaveBeenCalled();
    expect(result._meta?.windowId).toBe('terminal-context-reuse');
    expect(result._meta?.terminalSelectionMode).toBe('reuse');
  });

  it('uses the session query terminal when no windowId is provided', async () => {
    const tool = new QueryTool();
    const terminalService = makeTerminalService({
      output: 'latest-terminal-output\r\n',
      backlog: '',
      latestTerminalId: 'terminal-latest',
    });

    const result = await tool.execute(
      terminalService,
      {
        command: 'echo "latest"',
      },
      {
        sessionId: 'session-latest-reuse',
        agentId: 'agent-1',
      } as any
    );

    expect(terminalService.getLatestTerminalId).not.toHaveBeenCalled();
    expect(terminalService.generateTerminalId).not.toHaveBeenCalled();
    expect(terminalService.sendInput).not.toHaveBeenCalled();
    expect(terminalService.executeCommandInTerminal).toHaveBeenCalledWith(
      'aglit-query-session-latest-reuse',
      expect.stringContaining('echo "latest"'),
      expect.any(Object),
      'session-latest-reuse'
    );
    expect(result._meta?.windowId).toBe('aglit-query-session-latest-reuse');
    expect(result._meta?.terminalSelectionMode).toBe('session-query');
  });

  it('does not spawn a second session query terminal while the session query terminal is busy', async () => {
    const tool = new QueryTool();
    const terminalService = makeTerminalService({
      output: 'should-not-run\r\n',
      activeCommandEntryId: 'active-command-1',
    });

    const result = await tool.execute(
      terminalService,
      {
        command: 'echo "busy"',
      },
      {
        sessionId: 'session-latest-reuse',
        agentId: 'agent-1',
      } as any
    );

    const text = (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
    expect(result.isError).toBe(true);
    expect(text).toContain('Terminal Busy');
    expect(terminalService.generateTerminalId).not.toHaveBeenCalled();
    expect(terminalService.sendInput).not.toHaveBeenCalled();
    expect(terminalService.executeCommandInTerminal).not.toHaveBeenCalled();
    expect(result._meta?.windowId).toBe('aglit-query-session-latest-reuse');
    expect(result._meta?.terminalSelectionMode).toBe('session-query');
    expect(result._meta?.activeCommandEntryId).toBe('active-command-1');
  });

  it('rejects query injection into a busy explicit terminal', async () => {
    const tool = new QueryTool();
    const terminalService = makeTerminalService({
      output: 'should-not-run\r\n',
      activeCommandEntryId: 'active-command-1',
    });

    const result = await tool.execute(
      terminalService,
      {
        command: 'echo "busy"',
        windowId: 'terminal-busy',
      },
      {
        sessionId: 'session-busy',
        agentId: 'agent-1',
      } as any
    );

    const text = (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
    expect(result.isError).toBe(true);
    expect(text).toContain('Terminal Busy');
    expect(terminalService.sendInput).not.toHaveBeenCalled();
    expect(terminalService.executeCommandInTerminal).not.toHaveBeenCalled();
    expect(result._meta?.windowId).toBe('terminal-busy');
    expect(result._meta?.activeCommandEntryId).toBe('active-command-1');
  });

  it('uses the requested path as the working directory for session query terminals', async () => {
    const tool = new QueryTool();
    const createdSession = {
      isActive: true,
      headless: true,
      agentId: 'agent-1',
      activeCommandEntryId: null,
    };
    const terminalService = {
      getLatestTerminalId: jest.fn().mockReturnValue(undefined),
      generateTerminalId: jest.fn().mockReturnValue('terminal-generated'),
      getSession: jest.fn().mockReturnValueOnce(undefined).mockReturnValue(createdSession),
      getOrCreateSession: jest.fn().mockResolvedValue(createdSession),
      assertSessionCommandAllowed: jest.fn(),
      executeCommandInTerminal: jest.fn().mockResolvedValue({
        success: true,
        output: '',
        error: '',
        exitCode: 0,
        duration: 12,
      }),
      getSessionHistory: jest.fn().mockReturnValue([]),
      getTerminalBacklogSnapshot: jest.fn().mockResolvedValue(''),
    } as any;

    await tool.execute(
      terminalService,
      {
        command: 'pwd',
        path: '~/Projects/google-aglit',
      },
      {
        sessionId: 'session-isolated-path',
        agentId: 'agent-1',
      } as any
    );

    expect(terminalService.getOrCreateSession).toHaveBeenCalledWith(
      'session-isolated-path',
      expect.objectContaining({
        windowId: 'aglit-query-session-isolated-path',
        workingDirectory: expect.stringContaining('/Projects/google-aglit'),
      }),
      'agent-1'
    );
  });

  it('extracts only the tracked output for reused terminal queries', async () => {
    const tool = new QueryTool();
    const terminalService = makeTerminalService({ output: '', backlog: '' });
    terminalService.sendInput = jest
      .fn()
      .mockImplementation(async (_windowId: string, input: string) => {
        const normalized = input.replace(/\r/g, '');
        const startMatch = normalized.match(/__AGLIT_QUERY_[A-Z0-9a-z_]+_START__/);
        const endMatch = normalized.match(/__AGLIT_QUERY_[A-Z0-9a-z_]+_END__/);
        const startMarker = startMatch?.[0] ?? '__MISSING_START__';
        const endMarker = endMatch?.[0] ?? '__MISSING_END__';
        return {
          output: [
            'stale prompt output',
            startMarker,
            'packages/default-workspace/src/tools/custom_web_gmail/spec.openapi.json:4:{',
            'packages/default-workspace/src/tools/custom_web_gmail/index.ts:12:export class GmailTool {}',
            `${endMarker}:0`,
            'shell prompt>',
          ].join('\r\n'),
          duration: 12,
        };
      });

    const result = await tool.execute(
      terminalService,
      {
        command: 'rg -n "gmail" packages/default-workspace/src/tools/custom_web_gmail',
        windowId: 'terminal-reused-tracked',
      },
      {
        sessionId: 'session-reused-tracked',
        agentId: 'agent-1',
      } as any
    );

    const text = (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
    expect(text).toContain('custom_web_gmail/spec.openapi.json');
    expect(text).toContain('custom_web_gmail/index.ts');
    expect(text).not.toContain('stale prompt output');
    expect(text).not.toContain('shell prompt>');
  });

  it('falls back to backlog output when a reused terminal query stalls after approval', async () => {
    jest.useFakeTimers();
    try {
      const tool = new QueryTool();
      const command = 'sed -n "1,20p" public/app.js';
      const commandForExecution =
        process.platform === 'win32' ? command : `env PAGER=cat GIT_PAGER=cat LESS=FRX ${command}`;
      const terminalService = makeTerminalService({ output: '', backlog: '' });
      terminalService.sendInput = jest
        .fn()
        .mockImplementation(() => new Promise<{ output?: string; duration: number }>(() => {}));
      terminalService.getTerminalBacklogSnapshot = jest
        .fn()
        .mockResolvedValue(
          [
            commandForExecution,
            'const state = { selectedLabel: "inbox" };',
            'function renderThreadList() {',
            '  return state.selectedLabel;',
            '}',
            '➜ repo %',
          ].join('\r\n')
        );

      const executionPromise = tool.execute(
        terminalService,
        {
          command,
          windowId: 'terminal-stalled',
        },
        {
          sessionId: 'session-stalled',
          agentId: 'agent-1',
        } as any
      );

      await jest.advanceTimersByTimeAsync(4500);
      const result = await executionPromise;

      const text = (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
      expect(text).toContain('renderThreadList');
      expect(text).toContain('latest available history/backlog');
      expect(result._meta?.outputFromBacklogFallback).toBe(true);
      expect(result._meta?.timedOutWaitingForTerminal).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps safe cd-prefix and injects pager env after directory switch', async () => {
    const tool = new QueryTool();
    const terminalService = makeTerminalService({ output: '' });

    const result = await tool.execute(
      terminalService,
      {
        command: 'cd ~/Projects/aglit-ai && echo "fallback"',
        windowId: 'terminal-3',
      },
      {
        sessionId: 'session-3',
        agentId: 'agent-1',
      } as any
    );

    if (process.platform !== 'win32') {
      expect(terminalService.sendInput).toHaveBeenCalledWith(
        'terminal-3',
        expect.stringContaining(
          'cd ~/Projects/aglit-ai && env PAGER=cat GIT_PAGER=cat LESS=FRX echo "fallback"'
        ),
        true,
        'session-3'
      );
      expect(result._meta?.commandForExecution).toContain(
        'cd ~/Projects/aglit-ai && env PAGER=cat GIT_PAGER=cat LESS=FRX echo "fallback"'
      );
    }
  });

  it('injects --no-pager for git commands when missing', async () => {
    const tool = new QueryTool();
    const terminalService = makeTerminalService({ output: '' });

    const result = await tool.execute(
      terminalService,
      {
        command: 'git diff -- query-tool.ts',
        windowId: 'terminal-git',
      },
      {
        sessionId: 'session-git',
        agentId: 'agent-1',
      } as any
    );

    if (process.platform !== 'win32') {
      expect(terminalService.sendInput).toHaveBeenCalledWith(
        'terminal-git',
        expect.stringContaining(
          'env PAGER=cat GIT_PAGER=cat LESS=FRX git --no-pager diff -- query-tool.ts'
        ),
        true,
        'session-git'
      );
      expect(result._meta?.commandForExecution).toContain(
        'env PAGER=cat GIT_PAGER=cat LESS=FRX git --no-pager diff -- query-tool.ts'
      );
    }
  });

  it('injects --no-pager across chained git commands', async () => {
    const tool = new QueryTool();
    const terminalService = makeTerminalService({ output: '' });

    const result = await tool.execute(
      terminalService,
      {
        command: 'git status --short && git log -n 1 --oneline',
        windowId: 'terminal-git-chain',
      },
      {
        sessionId: 'session-git-chain',
        agentId: 'agent-1',
      } as any
    );

    if (process.platform !== 'win32') {
      expect(terminalService.sendInput).toHaveBeenCalledWith(
        'terminal-git-chain',
        expect.stringContaining(
          'env PAGER=cat GIT_PAGER=cat LESS=FRX git --no-pager status --short && git --no-pager log -n 1 --oneline'
        ),
        true,
        'session-git-chain'
      );
      expect(result._meta?.commandForExecution).toContain(
        'env PAGER=cat GIT_PAGER=cat LESS=FRX git --no-pager status --short && git --no-pager log -n 1 --oneline'
      );
    }
  });

  it('uses win32-safe command execution for chained git queries', async () => {
    await withPatchedPlatform('win32', async () => {
      const tool = new QueryTool();
      const terminalService = makeTerminalService({ output: '' });

      const result = await tool.execute(
        terminalService,
        {
          command: 'git status --short && git log -n 1 --oneline',
          windowId: 'terminal-win-git-chain',
        },
        {
          sessionId: 'session-win-git-chain',
          agentId: 'agent-1',
        } as any
      );

      expect(terminalService.sendInput).toHaveBeenCalledWith(
        'terminal-win-git-chain',
        expect.stringContaining(
          'git --no-pager status --short && git --no-pager log -n 1 --oneline\r'
        ),
        true,
        'session-win-git-chain'
      );
      expect(result._meta?.commandForExecution).toBe(
        'git --no-pager status --short && git --no-pager log -n 1 --oneline'
      );
      expect(String(result._meta?.commandForExecution)).not.toContain('PAGER=cat');
    });
  });

  it('keeps cd-prefix chain on win32 without POSIX env injection', async () => {
    await withPatchedPlatform('win32', async () => {
      const tool = new QueryTool();
      const terminalService = makeTerminalService({ output: '' });

      const result = await tool.execute(
        terminalService,
        {
          command: 'cd ~/Projects/aglit-ai && git status --short && git diff -- query-tool.ts',
          windowId: 'terminal-win-cd-chain',
        },
        {
          sessionId: 'session-win-cd-chain',
          agentId: 'agent-1',
        } as any
      );

      expect(terminalService.sendInput).toHaveBeenCalledWith(
        'terminal-win-cd-chain',
        expect.stringContaining(
          'cd ~/Projects/aglit-ai && git --no-pager status --short && git --no-pager diff -- query-tool.ts\r'
        ),
        true,
        'session-win-cd-chain'
      );
      expect(String(result._meta?.commandForExecution)).toContain(
        'cd ~/Projects/aglit-ai && git --no-pager status --short && git --no-pager diff -- query-tool.ts'
      );
      expect(String(result._meta?.commandForExecution)).not.toContain('PAGER=cat');
    });
  });

  it('sanitizes control sequences from captured output', async () => {
    const tool = new QueryTool();
    const noisyOutput =
      'echo "hello"\r\nhello\u0007\r\n\u001b]0;title\u0007\u001b[31mOK\u001b[0m\r\n➜ aglit-ai %\r\n';
    const terminalService = makeTerminalService({ output: noisyOutput, backlog: '' });

    const result = await tool.execute(
      terminalService,
      {
        command: 'echo \"hello\"',
        windowId: 'terminal-clean',
      },
      {
        sessionId: 'session-clean',
        agentId: 'agent-1',
      } as any
    );

    const text = (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
    expect(text).toContain('hello');
    expect(text).toContain('OK');
    expect(text).not.toContain('\u0007');
    expect(text).not.toContain('➜ aglit-ai %');
  });

  it('scopes captured output to the current command when previous command output is present', async () => {
    const tool = new QueryTool();
    const command = 'printf "line-1\\nline-2\\n"';
    const commandForExecution = `env PAGER=cat GIT_PAGER=cat LESS=FRX ${command}`;
    const mixedOutput = [
      'nvm is not compatible with the "npm_config_prefix" environment variable: currently set to "/opt/homebrew"',
      'On branch master',
      commandForExecution,
      'line-1',
      'line-2',
      '➜ history %',
      '',
    ].join('\r\n');
    const terminalService = makeTerminalService({ output: mixedOutput, backlog: '' });

    const result = await tool.execute(
      terminalService,
      {
        command,
        windowId: 'terminal-scope-current-command',
      },
      {
        sessionId: 'session-scope-current-command',
        agentId: 'agent-1',
      } as any
    );

    const text = (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
    expect(text).toContain('line-1');
    expect(text).toContain('line-2');
    expect(text).not.toContain('On branch master');
    expect(text).not.toContain('nvm is not compatible');
    expect(text).not.toContain('➜ history %');
  });

  it('removes pager noise lines from query output', async () => {
    const tool = new QueryTool();
    const pagerNoiseOutput = [
      'git diff -- file.ts',
      '(END)',
      'HELP -- Press RETURN for more, or q when done',
      '~',
      'No next tag  (press RETURN)',
      'actual useful line',
      '➜ aglit-ai %',
      '',
    ].join('\r\n');
    const terminalService = makeTerminalService({ output: pagerNoiseOutput, backlog: '' });

    const result = await tool.execute(
      terminalService,
      {
        command: 'git diff -- file.ts',
        windowId: 'terminal-pager-noise',
      },
      {
        sessionId: 'session-pager-noise',
        agentId: 'agent-1',
      } as any
    );

    const text = (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
    expect(text).toContain('actual useful line');
    expect(text).not.toContain('(END)');
    expect(text).not.toContain('HELP -- Press RETURN');
    expect(text).not.toContain('No next tag');
    expect(text).not.toContain('➜ aglit-ai %');
  });

  it('removes command echo and nvm shell-noise lines from query output', async () => {
    const tool = new QueryTool();
    const rawOutput = [
      'env PAGER=cat GIT_PAGER=cat LESS=FRX git --no-pager status',
      'nvm is not compatible with the \"npm_config_prefix\" environment variable: currently set to \"/opt/homebrew\"',
      'Run `unset npm_config_prefix` to unset it.',
      'On branch master',
      '',
    ].join('\r\n');
    const terminalService = makeTerminalService({ output: rawOutput, backlog: '' });

    const result = await tool.execute(
      terminalService,
      {
        command: 'git status',
        windowId: 'terminal-shell-noise',
      },
      {
        sessionId: 'session-shell-noise',
        agentId: 'agent-1',
      } as any
    );

    const text = (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
    expect(text).toContain('On branch master');
    expect(text).not.toContain('env PAGER=cat');
    expect(text).not.toContain('nvm is not compatible');
    expect(text).not.toContain('unset npm_config_prefix');
  });

  it('falls back to command-history output before backlog fallback', async () => {
    const tool = new QueryTool();
    const command = 'printf "line-1\\nline-2\\n"';
    const commandForExecution = `env PAGER=cat GIT_PAGER=cat LESS=FRX ${command}`;
    const historyOutput = [
      commandForExecution,
      'line-1',
      '(END)',
      'No next tag  (press RETURN)',
      'line-2',
      '➜ history %',
      '',
    ].join('\r\n');
    const terminalService = makeTerminalService({
      output: '',
      backlog: 'backlog should not be used',
      history: [
        {
          command: `${commandForExecution}\r`,
          rawOutput: historyOutput,
          output: historyOutput,
        },
      ],
    });

    const result = await tool.execute(
      terminalService,
      {
        command,
        windowId: 'terminal-history-fallback',
      },
      {
        sessionId: 'session-history-fallback',
        agentId: 'agent-1',
      } as any
    );

    const text = (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
    expect(text).toContain('line-1');
    expect(text).toContain('line-2');
    expect(text).not.toContain('backlog should not be used');
    expect(text).not.toContain('No next tag');
    expect(text).not.toContain('➜ history %');
    expect(result._meta?.outputFromCommandHistoryFallback).toBe(true);
    expect(result._meta?.outputFromBacklogFallback).toBe(false);
  });

  it('treats echoed command output as empty and falls back to command history', async () => {
    const tool = new QueryTool();
    const command = 'rg -n "linkedin|LinkedIn|custom_web_linkedin" packages';
    const commandForExecution =
      process.platform === 'win32' ? command : `env PAGER=cat GIT_PAGER=cat LESS=FRX ${command}`;
    const historyOutput = [
      commandForExecution,
      'packages/default-workspace/src/tools/custom_web_linkedin/main.ts:1:export const tool = true;',
      'packages/default-workspace/src/tools/custom_web_linkedin/spec.openapi.json:4:{',
      '➜ repo %',
      '',
    ].join('\r\n');
    const terminalService = makeTerminalService({
      output: `${commandForExecution}\r\n`,
      backlog: 'backlog should not be used',
      history: [
        {
          command: `${commandForExecution}\r`,
          rawOutput: historyOutput,
          output: historyOutput,
        },
      ],
    });

    const result = await tool.execute(
      terminalService,
      {
        command,
        windowId: 'terminal-history-echo-only',
      },
      {
        sessionId: 'session-history-echo-only',
        agentId: 'agent-1',
      } as any
    );

    const text = (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
    expect(text).toContain('custom_web_linkedin/main.ts');
    expect(text).not.toContain('backlog should not be used');
    expect(result._meta?.outputFromCommandHistoryFallback).toBe(true);
    expect(result._meta?.outputFromBacklogFallback).toBe(false);
  });

  it('rejects a truncated tracked wrapper and returns persisted command output', async () => {
    if (process.platform === 'win32') {
      return;
    }
    const tool = new QueryTool();
    const command = 'pgrep -fal "aglit-agle-agent"';
    const commandForExecution = `env PAGER=cat GIT_PAGER=cat LESS=FRX ${command}`;
    const terminalService = makeTerminalService({
      output: `; }; __aglit_query_status=$?; printf '\\n%s:%s\\n' '`,
      backlog: 'backlog should not be used',
      history: [
        {
          command: commandForExecution,
          output: `${commandForExecution}\n71143 mcp-stdio-server --agent-id aglit-agle-agent`,
        },
      ],
    });

    const result = await tool.execute(
      terminalService,
      { command },
      {
        sessionId: 'session-truncated-wrapper',
        agentId: 'agent-1',
      } as any
    );

    const text = (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
    expect(text).toContain('71143 mcp-stdio-server --agent-id aglit-agle-agent');
    expect(text).not.toContain('__aglit_query_status');
    expect(text).not.toContain('backlog should not be used');
    expect(result._meta?.outputFromCommandHistoryFallback).toBe(true);
  });

  it('trims oversized backlog fallback output', async () => {
    const tool = new QueryTool();
    const oversizedBacklog = Array.from({ length: 400 }, (_, idx) => `line-${idx}`).join('\n');
    const terminalService = makeTerminalService({ output: '', backlog: oversizedBacklog });

    const result = await tool.execute(
      terminalService,
      {
        command: 'echo "trim"',
        windowId: 'terminal-2',
      },
      {
        sessionId: 'session-2',
        agentId: 'agent-1',
      } as any
    );

    const text = (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
    expect(result._meta?.outputFromBacklogFallback).toBe(true);
    expect(result._meta?.backlogFallbackTrimmed).toBe(true);
    expect(text).toContain('Backlog output trimmed');
    expect(text).toContain('line-399');
  });
});
