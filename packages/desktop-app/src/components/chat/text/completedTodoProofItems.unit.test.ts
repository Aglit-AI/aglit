import { describe, expect, it } from '@jest/globals';

import {
  collectAssistantMessageAttachments,
  collectCompletedTodoProofItems,
  resolveCompletedTodoProofItem,
  resolveCompletedTodoProofItemFromTodo,
  resolveCompletedTodoProofItemsFromMetadata,
  resolveRespondToUserProofAttachmentFromMetadata,
} from './completedTodoProofItems';

describe('completedTodoProofItems', () => {
  it('collects completed todo proof items in the final-response window', () => {
    const tools = [
      {
        id: 'todo-0',
        toolName: 'p1_todo',
        toolId: 'p1_todo',
        arguments: { action: 'mark_done', todoId: 'before-window' },
        result: {
          todoId: 'before-window',
          content: 'Before window',
          status: 'completed',
        },
        timestamp: new Date('2026-02-25T16:52:14.000Z'),
      },
      {
        id: 'todo-1',
        toolName: 'p1_todo',
        toolId: 'p1_todo',
        arguments: { action: 'mark_done', todoId: 'todo-1' },
        result: {
          todoId: 'todo-1',
          content: 'Capture final layout proof',
          status: 'completed',
          proof: {
            id: 'proof-1',
            toolName: 'browser',
            displayName: 'Workspace screenshot',
            framePath: '/session-assets/test-agent/session-1/browsers/window/screenshots/proof.png',
          },
        },
        timestamp: new Date('2026-02-25T16:52:25.000Z'),
      },
      {
        id: 'todo-2',
        toolName: 'p1_todo',
        toolId: 'p1_todo',
        arguments: {
          action: 'mark_done',
          todoId: 'todo-2',
          cancelledType: 'not_possible',
        },
        result: {
          todoId: 'todo-2',
          content: 'Cancelled item',
          status: 'cancelled',
          cancelledType: 'not_possible',
        },
        timestamp: new Date('2026-02-25T16:52:26.000Z'),
      },
    ];

    const items = collectCompletedTodoProofItems(
      tools as any,
      tool => new Date(tool.timestamp as Date).getTime(),
      new Date('2026-02-25T16:52:15.000Z').getTime(),
      new Date('2026-02-25T16:52:29.000Z').getTime()
    );

    expect(items).toEqual([
      {
        id: 'todo-1',
        content: 'Capture final layout proof',
        proofLabel: 'Workspace screenshot',
        proofAssetPath:
          '/session-assets/test-agent/session-1/browsers/window/screenshots/proof.png',
        proofImagePath:
          '/session-assets/test-agent/session-1/browsers/window/screenshots/proof.png',
      },
    ]);
  });

  it('normalizes completed todo proof items from message metadata', () => {
    expect(
      resolveCompletedTodoProofItemsFromMetadata({
        completedTodoProofItems: [
          {
            id: 'todo-1',
            content: 'Validate rendering',
            proofLabel: 'Screenshot',
            proofImagePath:
              '/session-assets/test-agent/session-1/browsers/window/screenshots/proof.png',
          },
          { id: ' ', content: 'missing id' },
          { id: 'todo-2', content: ' ' },
        ],
      })
    ).toEqual([
      {
        id: 'todo-1',
        content: 'Validate rendering',
        proofLabel: 'Screenshot',
        proofAssetPath:
          '/session-assets/test-agent/session-1/browsers/window/screenshots/proof.png',
        proofImagePath:
          '/session-assets/test-agent/session-1/browsers/window/screenshots/proof.png',
      },
    ]);
  });

  it('preserves an agent/session-scoped proof asset without rescoping it', () => {
    const scopedAsset =
      '/session-assets/my-agent/my-session/desktop/display-1/screenshots/proof.webp';
    expect(
      resolveCompletedTodoProofItemsFromMetadata({
        completedTodoProofItems: [
          { id: 'todo-1', content: 'Verify production', proofImagePath: scopedAsset },
        ],
      })[0]?.proofImagePath
    ).toBe(scopedAsset);
  });

  it('uses the original scoped proof image when a legacy result omits framePath', () => {
    const sourceFramePath =
      '/session-assets/my-agent/my-session/desktop/display-1/screenshots/source.webp';
    expect(
      resolveCompletedTodoProofItem({
        id: 'todo-proof',
        toolName: 'p1_todo',
        toolId: 'p1_todo',
        arguments: { action: 'mark_done', todoId: 'todo-legacy' },
        result: {
          todoId: 'todo-legacy',
          content: 'Verify the updated UI',
          status: 'completed',
          proof: {
            id: 'proof-legacy',
            toolName: 'p1_desktop',
            sourceFramePath,
          },
        },
      } as any)
    ).toEqual({
      id: 'todo-legacy',
      content: 'Verify the updated UI',
      proofLabel: 'p1_desktop',
      proofAssetPath: sourceFramePath,
      proofImagePath: sourceFramePath,
    });
  });

  it('reads proof from the persisted BaseTool _meta.result payload', () => {
    const scopedAsset =
      '/session-assets/my-agent/my-session/desktop/display-1/screenshots/persisted.webp';
    expect(
      resolveCompletedTodoProofItem({
        id: 'todo-proof-persisted',
        toolName: 'p1_todo',
        toolId: 'p1_todo',
        arguments: { action: 'mark_done', todoId: 'todo-persisted' },
        result: {
          success: true,
          _meta: {
            result: {
              todoId: 'todo-persisted',
              content: 'Verify persisted proof rendering',
              status: 'completed',
              proof: {
                displayName: 'Final product screenshot',
                imageAssetUri: scopedAsset,
              },
            },
          },
        },
      } as any)
    ).toEqual({
      id: 'todo-persisted',
      content: 'Verify persisted proof rendering',
      proofLabel: 'Final product screenshot',
      proofAssetPath: scopedAsset,
      proofImagePath: scopedAsset,
    });
  });

  it('keeps video proof playable while rendering its image thumbnail', () => {
    const videoAsset = '/session-assets/my-agent/my-session/recordings/proof.mov';
    const thumbnail = '/session-assets/my-agent/my-session/proofs/proof-thumbnail.png';
    expect(
      resolveCompletedTodoProofItem({
        id: 'todo-video-proof',
        toolName: 'p1_todo',
        toolId: 'p1_todo',
        arguments: { action: 'mark_done', todoId: 'todo-video' },
        result: {
          todoId: 'todo-video',
          content: 'Verify stream continuity',
          status: 'completed',
          proof: {
            displayName: 'Video proof',
            assetUri: videoAsset,
            mimeType: 'video/quicktime',
            thumbnailAssetUri: thumbnail,
          },
        },
      } as any)
    ).toEqual({
      id: 'todo-video',
      content: 'Verify stream continuity',
      proofLabel: 'Video proof',
      proofAssetPath: videoAsset,
      proofMimeType: 'video/quicktime',
      proofImagePath: thumbnail,
    });
  });

  it('renders an image when persisted proof only contains assetUri', () => {
    const imageAsset = '/session-assets/my-agent/my-session/proofs/final.png';
    expect(
      resolveCompletedTodoProofItem({
        id: 'todo-image-proof',
        toolName: 'p1_todo',
        toolId: 'p1_todo',
        arguments: { action: 'mark_done', todoId: 'todo-image' },
        result: {
          todoId: 'todo-image',
          content: 'Verify reply image',
          status: 'completed',
          proof: { assetUri: imageAsset, mimeType: 'image/png' },
        },
      } as any)
    ).toEqual({
      id: 'todo-image',
      content: 'Verify reply image',
      proofAssetPath: imageAsset,
      proofMimeType: 'image/png',
      proofImagePath: imageAsset,
    });
  });

  it('renders the original image when a smaller thumbnail is available', () => {
    const imageAsset = '/session-assets/my-agent/my-session/proofs/full.png';
    expect(
      resolveCompletedTodoProofItem({
        id: 'todo-full-proof',
        toolName: 'p1_todo',
        toolId: 'p1_todo',
        arguments: { action: 'mark_done', todoId: 'todo-full' },
        result: {
          todoId: 'todo-full',
          content: 'Review proof',
          status: 'completed',
          proof: {
            assetUri: imageAsset,
            thumbnailAssetUri: '/session-assets/my-agent/my-session/proofs/small.png',
            mimeType: 'image/png',
          },
        },
      } as any)?.proofImagePath
    ).toBe(imageAsset);
  });

  it('restores an image-only persisted asset into the renderable image field', () => {
    const imageAsset = '/session-assets/my-agent/my-session/proofs/persisted.webp';
    expect(
      resolveCompletedTodoProofItemsFromMetadata({
        completedTodoProofItems: [
          {
            id: 'todo-image',
            content: 'Verify persisted reply image',
            proofAssetPath: imageAsset,
            proofMimeType: 'image/webp',
          },
        ],
      })
    ).toEqual([
      {
        id: 'todo-image',
        content: 'Verify persisted reply image',
        proofAssetPath: imageAsset,
        proofMimeType: 'image/webp',
        proofImagePath: imageAsset,
      },
    ]);
  });

  it('restores a persisted playable video and its thumbnail without tool history', () => {
    const videoAsset = '/session-assets/my-agent/my-session/recordings/persisted.mp4';
    const thumbnail = '/session-assets/my-agent/my-session/proofs/persisted-thumbnail.webp';
    expect(
      resolveCompletedTodoProofItemsFromMetadata({
        completedTodoProofItems: [
          {
            id: 'todo-video',
            content: 'Verify persisted video proof',
            proofAssetPath: videoAsset,
            proofMimeType: 'video/mp4',
            proofImagePath: thumbnail,
          },
        ],
      })
    ).toEqual([
      {
        id: 'todo-video',
        content: 'Verify persisted video proof',
        proofAssetPath: videoAsset,
        proofMimeType: 'video/mp4',
        proofImagePath: thumbnail,
      },
    ]);
  });

  it('restores only one card when persisted metadata repeats the same todo', () => {
    expect(
      resolveCompletedTodoProofItemsFromMetadata({
        completedTodoProofItems: [
          { id: 'todo-1', content: 'Verify playback' },
          { id: 'todo-1', content: 'Verify playback' },
        ],
      })
    ).toEqual([{ id: 'todo-1', content: 'Verify playback' }]);
  });

  it('restores a completed todo card from the durable todo record after tool history is pruned', () => {
    const videoAsset = '/session-assets/sessions/session-1/desktop/proof.mp4';
    const thumbnail = '/session-assets/sessions/session-1/desktop/proof-thumbnail.png';
    expect(
      resolveCompletedTodoProofItemFromTodo({
        id: 'todo-durable',
        content: 'Verify tab continuity',
        status: 'completed',
        type: 'todo',
        createdAt: '2026-09-02T00:00:00.000Z',
        updatedAt: '2026-09-02T00:01:00.000Z',
        completedAt: '2026-09-02T00:01:00.000Z',
        completionSummary: 'The stream stayed connected across the tab switch.',
        proof: {
          id: videoAsset,
          toolName: 'media_proof',
          timestamp: Date.now(),
          assetUri: videoAsset,
          mimeType: 'video/mp4',
          thumbnailAssetUri: thumbnail,
        },
      })
    ).toEqual({
      id: 'todo-durable',
      content: 'Verify tab continuity',
      kind: 'todo',
      completionSummary: 'The stream stayed connected across the tab switch.',
      proofLabel: 'media_proof',
      proofAssetPath: videoAsset,
      proofMimeType: 'video/mp4',
      proofImagePath: thumbnail,
    });
  });

  it('ignores stored task-complete rows so they cannot become green cards', () => {
    expect(
      resolveCompletedTodoProofItemsFromMetadata({
        completedTodoProofItems: [
          { id: 'task-complete', content: 'Task complete', kind: 'task' },
          { id: 'todo-1', content: 'Verify playback', kind: 'todo' },
        ],
      })
    ).toEqual([{ id: 'todo-1', content: 'Verify playback', kind: 'todo' }]);
  });

  it('promotes respond_to_user proof onto the reply as an attachment', () => {
    const imageAsset = '/session-assets/sessions/session-1/desktop/final.png';
    expect(
      resolveRespondToUserProofAttachmentFromMetadata({
        source: 'respond_to_user',
        completionKind: 'task',
        proof: {
          assetUri: imageAsset,
          mimeType: 'image/png',
          thumbnailAssetUri: imageAsset,
          caption: 'Final UI',
        },
      })
    ).toEqual({
      name: 'Final UI',
      mimeType: 'image/png',
      renderAs: 'image',
      url: imageAsset,
      sessionAssetUri: imageAsset,
      previewUrl: imageAsset,
      previewSessionAssetUri: imageAsset,
    });
  });

  it('restores legacy final proof metadata that predates the respond_to_user source marker', () => {
    const videoAsset = '/session-assets/sessions/session-1/desktop/final.mp4';
    expect(
      resolveRespondToUserProofAttachmentFromMetadata({
        proof: {
          assetUri: videoAsset,
          mimeType: 'video/mp4',
          thumbnailAssetUri: '/session-assets/sessions/session-1/desktop/final.png',
        },
      })?.url
    ).toBe(videoAsset);
  });

  it('does not promote todo or speak proof onto a reply attachment', () => {
    expect(
      resolveRespondToUserProofAttachmentFromMetadata({
        source: 'todo_completed',
        proof: {
          assetUri: '/session-assets/sessions/session-1/desktop/todo.png',
          mimeType: 'image/png',
        },
      })
    ).toBeNull();
  });

  it('does not duplicate proof already present as a message attachment', () => {
    const imageAsset = '/session-assets/sessions/session-1/desktop/final.png';
    expect(
      collectAssistantMessageAttachments(
        [
          {
            name: 'Final UI',
            mimeType: 'image/png',
            renderAs: 'image',
            url: imageAsset,
            sessionAssetUri: imageAsset,
          },
        ],
        {
          source: 'respond_to_user',
          proof: {
            assetUri: imageAsset,
            mimeType: 'image/png',
            caption: 'Final UI',
          },
        }
      )
    ).toEqual([
      {
        name: 'Final UI',
        mimeType: 'image/png',
        renderAs: 'image',
        url: imageAsset,
        sessionAssetUri: imageAsset,
      },
    ]);
  });
});
