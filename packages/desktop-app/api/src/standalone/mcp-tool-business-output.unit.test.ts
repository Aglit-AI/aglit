import { normalizeMcpBusinessOutput } from './mcp-tool-business-output';

const sessionResourceUri = '/session-resources/aglit-eglit-agent/existing-session/terminal';
const refs = {
  sessionResourceUri,
  sessionResourceMarkdown: `[Open resource](${sessionResourceUri})`,
};

describe('model-facing MCP business output', () => {
  it('exposes recorded terminal output to structured-content clients and retains native proof', () => {
    const content = [{ type: 'text', text: 'Output: C:\\Users\\User\\Projects\\aglit-ai' }];
    const metadata = {
      result: { output: 'C:\\Users\\User\\Projects\\aglit-ai', windowId: 'terminal' },
      ...refs,
    };
    const result = normalizeMcpBusinessOutput({
      content,
      _meta: metadata,
      structuredContent: refs,
    });
    expect(result.structuredContent).toEqual({ ...metadata.result, ...refs });
    expect(result.content).toBe(content);
    expect(result._meta).toBe(metadata);
  });

  it('preserves canonical business structured content without merging legacy output', () => {
    const result = {
      structuredContent: { output: 'current', ...refs },
      _meta: { result: { output: 'old' } },
    };
    expect(normalizeMcpBusinessOutput(result)).toBe(result);
  });

  it('keeps native file text model-visible when there is no typed result', () => {
    const result = {
      content: [{ type: 'text', text: 'Actual file contents' }],
      _meta: refs,
      structuredContent: refs,
    };
    expect(normalizeMcpBusinessOutput(result)).toEqual({ content: result.content, _meta: refs });
  });

  it('promotes typed output when structured content is absent', () => {
    const result = { content: [], _meta: { result: { output: 'recorded output' } } };
    expect(normalizeMcpBusinessOutput(result)).toMatchObject({
      structuredContent: { output: 'recorded output' },
    });
  });

  it('keeps the human follow-up and acknowledgment hint visible to text-only clients', () => {
    const result = normalizeMcpBusinessOutput({
      content: [
        { type: 'text', text: 'Tool skipped\nA new message arrived before this tool started.' },
      ],
      structuredContent: { skipped: true },
      _meta: {
        x_aglit_user_msg: 'Continue on Grok and show the original chat working.',
        x_aglit_ai_hint:
          '[INSTRUCTIONS] User follow-up received while the tool was running. Use p1_system speak.',
      },
    });
    expect(result.structuredContent).toBeUndefined();
    expect(result.content.slice(0, 2)).toEqual([
      { type: 'text', text: 'Tool skipped\nA new message arrived before this tool started.' },
      { type: 'text', text: 'Continue on Grok and show the original chat working.' },
    ]);
    expect(JSON.stringify(result.content)).toContain('[INSTRUCTIONS]');
    expect(JSON.stringify(result.content)).toContain('p1_system');
  });

  it('keeps agent coordination attributed and model-visible in native content', () => {
    const result = normalizeMcpBusinessOutput({
      content: [
        { type: 'text', text: 'Tool skipped\nA new message arrived before this tool started.' },
      ],
      structuredContent: { skipped: true },
      _meta: {
        x_aglit_agent_messages: ['Owner deploy-20260916-072325 PID 78506'],
        x_aglit_ai_hint:
          '[INTERNAL UPDATES] These are agent coordination or runtime recovery results',
      },
    });
    expect(result.structuredContent).toBeUndefined();
    expect(result.content.slice(0, 2)).toEqual([
      { type: 'text', text: 'Tool skipped\nA new message arrived before this tool started.' },
      {
        type: 'text',
        text: '[AGENT COORDINATION]\nOwner deploy-20260916-072325 PID 78506',
      },
    ]);
    expect(result._meta?.x_aglit_agent_messages).toEqual([
      'Owner deploy-20260916-072325 PID 78506',
    ]);
  });
});

it('retains structured-only business output when exposing runtime guidance to text clients', () => {
  const result = normalizeMcpBusinessOutput({
    content: [],
    structuredContent: { output: 'actual result' },
    _meta: { x_aglit_ai_hint: 'next step' },
  });
  expect(JSON.stringify(result.content)).toContain('actual result');
  expect(JSON.stringify(result.content)).toContain('next step');
});
