import { readableToolMessage, resolveToolResponseFallbackSummary } from './readable-tool-summary';

describe('generic response preview', () => {
  it('preserves malformed attribution and ordinary user examples', () => {
    const example = 'Message context (attribution; manager authority is scoped): example\n\nKeep this';
    expect(readableToolMessage(example)).toBe(example);
  });
  it.each([
    ['plain output', 'Found 3 matching files', undefined, 'Found 3 matching files'],
    ['MCP output', { content: [{ type: 'text', text: 'Saved project preferences' }] }, undefined, 'Saved project preferences'],
    ['persisted output', JSON.stringify({ summary: 'Updated 2 settings' }), undefined, 'Updated 2 settings'],
    ['audited presentation result', { success: true }, { summary: 'Connected to the device' }, 'Connected to the device'],
    ['metadata-only result', { success: true }, undefined, 'Completed'],
    ['missing result', null, undefined, 'Waiting for result'],
  ])('renders %s', (_name, result, presentationResult, expected) => {
    expect(resolveToolResponseFallbackSummary(result, presentationResult)).toBe(expected);
  });

  it.each([' ', '\n\n'])('decodes legacy success JSON with separator %p', separator => {
    expect(resolveToolResponseFallbackSummary(
      'Tool execution successful:' + separator + JSON.stringify({ success: true, employees: [{ name: 'Agle' }] }),
      undefined
    )).toBe('Completed');
    expect(resolveToolResponseFallbackSummary(
      'Tool execution successful:' + separator + JSON.stringify({ success: false, error: 'Device offline' }),
      undefined
    )).toBe('Device offline');
  });

  it('keeps an in-flight execution running even when partial output exists', () => {
    expect(resolveToolResponseFallbackSummary({ text: 'Partial output' }, undefined, true)).toBe('Running');
  });
});
