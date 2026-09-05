import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';

import { describe, expect, it, jest } from '@jest/globals';

import { MarkTodoDoneResponse } from './MarkTodoDoneResponse';

jest.mock('@/components/shared/SecureMedia', () => ({
  resolveSessionAssetSrc: (paths: Array<string | null | undefined>) => paths.find(Boolean) ?? null,
  SecureImage: ({ alt, className, loading, src }: Record<string, string>) => (
    <img alt={alt} className={className} loading={loading as 'lazy'} src={src} />
  ),
}));

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({
    t: (key: string) => {
      if (key === 'toolResponse.todoCompleted') return 'Todo completed';
      if (key === 'toolResponse.todoCancelled') return 'Todo cancelled';
      if (key === 'toolResponse.failedToUpdateTodo') return 'Failed to update todo';
      if (key === 'toolResponse.id') return 'ID';
      return key;
    },
  }),
}));

const renderResponse = (element: ReactElement) => renderToStaticMarkup(element);

describe('MarkTodoDoneResponse', () => {
  it('shows todo content and proof screenshot when provided', async () => {
    const markup = renderResponse(
      <MarkTodoDoneResponse
        args={{ todoId: 'todo-1' }}
        result={{
          todoId: 'todo-1',
          content: 'Capture final layout proof',
          status: 'completed',
          completionSummary: 'Captured and inspected the finished layout.',
          proof: {
            id: 'proof-1',
            toolName: 'browser',
            displayName: 'Workspace screenshot',
            imageAssetUri: '/session-assets/sessions/test/frame.png',
          },
        }}
      />
    );

    expect(markup).toContain('✓ Capture final layout proof');
    expect(markup).toContain('Capture final layout proof');
    expect(markup).not.toContain('Todo:');
    expect(markup).not.toContain('todo-1');
    expect(markup).not.toContain('proof-1');
    expect(markup).not.toContain('Captured and inspected the finished layout.');
    expect(markup).not.toContain('Proof:');
    expect(markup).not.toContain('bg-emerald-50');
    expect(markup).toContain('alt="✓ Capture final layout proof"');
    expect(markup).toContain('src="/session-assets/sessions/test/frame.png"');
  });

  it('uses a neutral text fallback when image proof is unavailable', () => {
    const markup = renderResponse(
      <MarkTodoDoneResponse
        args={{ todoId: 'todo-1' }}
        result={{
          todoId: 'todo-1',
          content: 'Capture final layout proof',
          status: 'completed',
          completionSummary: 'Captured and inspected the finished layout.',
        }}
      />
    );

    expect(markup).toContain('Todo:');
    expect(markup).toContain('Capture final layout proof');
    expect(markup).not.toContain('todo-1');
    expect(markup).toContain('Captured and inspected the finished layout.');
    expect(markup).toContain('bg-muted/40');
    expect(markup).not.toContain('bg-emerald-50');
  });

  it('hides internal proof labels in the text fallback', () => {
    const markup = renderResponse(
      <MarkTodoDoneResponse
        args={{ todoId: 'todo-1' }}
        result={{
          todoId: 'todo-1',
          content: 'Validate reload and playback',
          status: 'completed',
          completionSummary: 'Image and video cards survived reload.',
          proof: {
            displayName: 'Image proof',
            caption: 'Tool: Image proof',
            toolName: 'p1_todo',
          },
        }}
      />
    );

    expect(markup).toContain('Image and video cards survived reload.');
    expect(markup).not.toContain('Proof:');
    expect(markup).not.toContain('Image proof');
    expect(markup).not.toContain('Tool: Image proof');
    expect(markup).not.toContain('p1_todo');
  });
});
