import { McpRuntimeGenerationTracker } from './mcp-runtime-generation';

describe('McpRuntimeGenerationTracker', () => {
  it('detects a real supervisor generation promotion exactly once', () => {
    const tracker = new McpRuntimeGenerationTracker();

    expect(tracker.observe('generation-a')).toEqual({
      activeGenerationId: 'generation-a',
      changed: false,
      previousGenerationId: null,
    });
    expect(tracker.observe('generation-b')).toEqual({
      activeGenerationId: 'generation-b',
      changed: true,
      previousGenerationId: 'generation-a',
    });
    expect(tracker.observe('generation-b')).toEqual({
      activeGenerationId: 'generation-b',
      changed: false,
      previousGenerationId: 'generation-b',
    });
  });

  it('ignores missing health metadata without forgetting the active generation', () => {
    const tracker = new McpRuntimeGenerationTracker();
    tracker.observe('generation-a');

    expect(tracker.observe(undefined)).toEqual({
      activeGenerationId: 'generation-a',
      changed: false,
      previousGenerationId: 'generation-a',
    });
  });
});
