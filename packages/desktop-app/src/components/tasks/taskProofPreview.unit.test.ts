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

  it('reads explicit proof from a persisted BaseTool _meta.result payload', () => {
    const explicitProof = '/session-assets/test-agent/session-1/proofs/persisted.webp';

    expect(
      resolvePreviewFramePathFromToolExecutions([
        execution('persisted-task-proof', {
          toolName: 'p1_task',
          result: {
            success: true,
            _meta: {
              result: {
                status: 'completed',
                proof: { imageAssetUri: explicitProof },
              },
            },
          },
        }),
      ])
    ).toBe(explicitProof);
  });
});

describe('resolveTaskRecordProofPath', () => {
  it('uses the original proof image when a smaller thumbnail is also stored', () => {
    expect(
      resolveTaskRecordProofPath({
        proof: {
          assetUri: '/session-assets/agent/session/proofs/original.png',
          thumbnailAssetUri: '/session-assets/agent/session/proofs/thumbnail.png',
        },
      })
    ).toBe('/session-assets/agent/session/proofs/original.png');
  });

  it('uses the final explicit task proof image instead of an ambient preview frame', () => {
    expect(
      resolveTaskRecordProofPath({
        status: 'completed',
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
