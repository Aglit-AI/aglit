import { describe, expect, it } from '@jest/globals';

import {
  collectCompletedTodoProofItems,
  resolveCompletedTodoProofItem,
  resolveCompletedTodoProofItemsFromMetadata,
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
            framePath:
              '/session-assets/test-agent/session-1/browsers/window/screenshots/proof.png',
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
      proofImagePath: scopedAsset,
    });
  });
});
