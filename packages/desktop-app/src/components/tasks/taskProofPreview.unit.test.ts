import type { ToolExecutionRecord } from '@aglit-ai/types';

import {
  resolvePreviewFramePathFromToolExecutions,
  resolveTaskRecordProofPath,
} from './taskProofPreview';

const execution = (id: string, values: Partial<ToolExecutionRecord>): ToolExecutionRecord =>
  ({
    id,
    toolName: 'p1_desktop',
    arguments: {},
    ...values,
  }) as ToolExecutionRecord;

describe('resolvePreviewFramePathFromToolExecutions', () => {
  it('prioritizes an explicit completed-todo proof over a newer ambient frame', () => {
    const explicitProof = '/session-assets/sessions/session-1/proofs/good.png';
    const ambientFrame = '/session-assets/sessions/session-1/frames/random.png';

    expect(
      resolvePreviewFramePathFromToolExecutions([
        execution('todo-proof', {
          toolName: 'p1_todo',
          arguments: {
            action: 'mark_done',
            proof: { imageAssetUri: explicitProof },
          },
        }),
        execution('ambient-frame', {
          result: { latestFramePath: ambientFrame },
        }),
      ])
    ).toBe(explicitProof);
  });
});

describe('resolveTaskRecordProofPath', () => {
  it('uses the final explicit task proof image instead of an ambient preview frame', () => {
    expect(
      resolveTaskRecordProofPath({
        recentPreviewFramePath: '/session-assets/sessions/session-1/frames/random.png',
        description: [
          'Completed with visual evidence.',
          '- First proof: /session-assets/sessions/session-1/proofs/earlier.png',
          '![Final result](/session-assets/sessions/session-1/proofs/final.webp)',
        ].join('\n'),
      })
    ).toBe('/session-assets/sessions/session-1/proofs/final.webp');
  });
});
