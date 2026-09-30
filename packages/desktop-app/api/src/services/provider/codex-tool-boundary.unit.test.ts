import { hasUnfinishedCodexTool } from './codex-tool-boundary';
const event = (type: string, id = 'a') =>
  '[STDOUT] ' + JSON.stringify({ type, item: { type: 'mcp_tool_call', id } });
describe('Codex interruption boundary', () => {
  it('waits for every in-flight tool output to be recorded', () => {
    const start = [event('item.started'), event('item.started', 'b')];
    expect(hasUnfinishedCodexTool(start.join('\n'))).toBe(true);
    expect(hasUnfinishedCodexTool([...start, event('item.completed')].join('\n'))).toBe(true);
    expect(
      hasUnfinishedCodexTool(
        [...start, event('item.completed'), event('item.completed', 'b')].join('\n')
      )
    ).toBe(false);
  });
  it('does not treat an incomplete result line as a completed call', () => {
    expect(hasUnfinishedCodexTool(event('item.started') + '\n[STDOUT] {')).toBe(true);
  });
});
