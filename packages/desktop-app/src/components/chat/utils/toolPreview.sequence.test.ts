/// <reference types="jest" />
import { resolveToolPreviewFrame } from './toolPreview';

jest.mock('@aglit-ai/types', () => ({
  WELL_KNOWN_APP_IDS: { FILE: 'file', TERMINAL: 'terminal' },
  deriveToolIcon: () => null,
  getToolSchema: () => undefined,
}));
jest.mock('../../../stores/liveStreamStore', () => ({
  deriveStreamTargetHints: () => ({}),
  findStreamForToolPreview: () => null,
  hasUniqueStreamTargetTuple: () => false,
  streamMatchesTargetTuple: () => true,
}));

it('follows the most recently controlled tab of a running multi-tab execution', () => {
  const stream = (id: string, timestamp: number, executionId = 'sequence') => ({
    streamId: id, appId: 'com.google.Chrome', tabId: id,
    annotations: [{ timestamp, executionId }],
    frames: [{ type: 'visual', path: `/session-assets/agent/session/${id}.png`, timestamp }],
    updatedAt: timestamp, status: 'running',
  }) as any;
  const first = stream('first', 100);
  const current = stream('current', 200);
  const unrelated = stream('unrelated', 300, 'other');
  const resolve = (streams: any[]) => resolveToolPreviewFrame({
    normalizedToolId: 'p1_browser', args: { action: 'run_sequence' }, executionId: 'sequence', streams,
  });
  expect(resolve([first, current, unrelated]).streamId).toBe('current');
  expect(resolve([current, first, unrelated]).streamId).toBe('current');
  first.annotations.push({ timestamp: 400, executionId: 'sequence' });
  expect(resolve([current, unrelated, first]).streamId).toBe('first');
});
