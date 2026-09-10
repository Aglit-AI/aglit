import { normalizeMcpBusinessOutput } from './mcp-tool-business-output';

const sessionResourceUri = '/session-resources/aglit-eglit-agent/existing-session/terminal';
const refs = { sessionResourceUri, sessionResourceMarkdown: `[Open resource](${sessionResourceUri})` };

describe('model-facing MCP business output', () => {
  it('exposes recorded terminal output to structured-content clients and retains native proof', () => {
    const content = [{ type: 'text', text: 'Output: C:\\Users\\User\\Projects\\aglit-ai' }];
    const metadata = { result: { output: 'C:\\Users\\User\\Projects\\aglit-ai', windowId: 'terminal' }, ...refs };
    const result = normalizeMcpBusinessOutput({ content, _meta: metadata, structuredContent: refs });
    expect(result.structuredContent).toEqual({ ...metadata.result, ...refs });
    expect(result.content).toBe(content);
    expect(result._meta).toBe(metadata);
  });

  it('preserves canonical business structured content without merging legacy output', () => {
    const result = { structuredContent: { output: 'current', ...refs }, _meta: { result: { output: 'old' } } };
    expect(normalizeMcpBusinessOutput(result)).toBe(result);
  });

  it('keeps native file text model-visible when there is no typed result', () => {
    const result = { content: [{ type: 'text', text: 'Actual file contents' }], _meta: refs, structuredContent: refs };
    expect(normalizeMcpBusinessOutput(result)).toEqual({ content: result.content, _meta: refs });
  });

  it('promotes typed output when structured content is absent', () => {
    const result = { content: [], _meta: { result: { output: 'recorded output' } } };
    expect(normalizeMcpBusinessOutput(result)).toMatchObject({ structuredContent: { output: 'recorded output' } });
  });
});
