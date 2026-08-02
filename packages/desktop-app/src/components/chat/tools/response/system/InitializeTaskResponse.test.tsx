import { renderToStaticMarkup } from 'react-dom/server.node';

import { describe, expect, it } from '@jest/globals';

import { InitializeTaskResponse } from './InitializeTaskResponse';

describe('InitializeTaskResponse', () => {
  it('renders the task title and links the public task ID', () => {
    const markup = renderToStaticMarkup(
      <InitializeTaskResponse
        args={{ action: 'set_chat_title', title: 'Keep desktop stream connected' }}
        result={{
          action: 'set_chat_title',
          success: true,
          title: 'Keep desktop stream connected',
          taskId: '807a5191-ac2e-401f-b813-274cc98c298b',
          ticketId: 'AGLE-42',
        }}
      />
    );

    expect(markup).toContain('Task initialized');
    expect(markup).not.toContain('Task initialized (AGLE-42)');
    expect(markup).toContain('Task Title:');
    expect(markup).toContain('Keep desktop stream connected');
    expect(markup).toContain('AGLE-42');
    expect(markup).toContain('href="/tasks/807a5191-ac2e-401f-b813-274cc98c298b"');
    expect(markup).toContain('>AGLE-42</a>');
  });
});
