import { describe, expect, it, jest } from '@jest/globals';
import { renderToStaticMarkup } from 'react-dom/server.node';

import { AddTodosResponse } from './AddTodosResponse';
import type { ReactElement } from 'react';

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({
    t: (key: string, values?: Record<string, number>) => {
      if (key === 'toolResponse.addedTodos') return `Added ${values?.count ?? 0} todos`;
      if (key === 'toolResponse.failedToAddTodos') return 'Failed to add todos';
      if (key === 'toolResponse.todoProgress') {
        return `${values?.completed ?? 0}/${values?.total ?? 0} done`;
      }
      if (key === 'toolResponse.moreItems') return `${values?.count ?? 0} more`;
      if (key === 'toolResponse.noContent') return 'No content';
      return key;
    },
  }),
}));

const renderResponse = (element: ReactElement) => renderToStaticMarkup(element);

describe('AddTodosResponse', () => {
  it('shows added count and renders snapshot items', async () => {
    // Ensure typed output is reflected in the summary and list snapshot.
    const markup = renderResponse(
      <AddTodosResponse
        args={{}}
        result={{
          addedCount: 2,
          addedItems: [
            { id: 'a', content: 'Write docs' },
            { id: 'b', content: 'Ship release' },
          ],
          summary: { total: 2, pending: 2, inProgress: 0, completed: 0, cancelled: 0 },
        }}
      />
    );

    expect(markup).toContain('Added 2 todos');
    expect(markup).toContain('0/2 done');
    expect(markup).toContain('Write docs');
    expect(markup).toContain('Ship release');
  });

  it('handles error state without typed output', async () => {
    // The response should gracefully indicate failure when metadata is missing.
    const markup = renderResponse(
      <AddTodosResponse args={{}} result={null} isError={true} />
    );

    expect(markup).toContain('Failed to add todos');
  });

  it('uses requested item names when typed output is unavailable', async () => {
    // Streaming previews can briefly render before typed output is attached.
    const markup = renderResponse(
      <AddTodosResponse args={{ items: ['Fix stream rail', 'Validate preview card'] }} result={null} />
    );

    expect(markup).toContain('Added 2 todos');
    expect(markup).toContain('Fix stream rail');
    expect(markup).toContain('Validate preview card');
    expect(markup).not.toContain('Failed to add todos');
  });
});
