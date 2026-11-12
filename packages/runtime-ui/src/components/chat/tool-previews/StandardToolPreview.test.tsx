/// <reference types="jest" />
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';
import { StandardToolPreview } from './StandardToolPreview';
import { ToolPreviewBodyProvider } from '../tools/components/ToolPreviewHeader';

describe('generic result cards', () => {
  it('keeps long output in a bounded wrapping body instead of a truncated header', () => {
    const summary = 'Inspection returned a long result. '.repeat(30);
    const markup = renderToStaticMarkup(createElement(StandardToolPreview, {
      fallbackTitle: 'Inspect pinned chats', summary,
    }));
    expect(markup).toContain('data-standard-tool-preview');
    expect(markup).toContain('max-h-36');
    expect(markup).toContain(summary);
    expect(markup).not.toContain('data-tool-preview-header-detail');
  });
  it('shows a status instead of repeating the same reason', () => {
    const markup = renderToStaticMarkup(createElement(StandardToolPreview, {
      fallbackTitle: 'Inspect pinned chats', summary: 'Inspect pinned chats',
    }));
    expect(markup.match(/Inspect pinned chats/g)).toHaveLength(2); // heading and its title
    expect(markup).toContain('Completed');
  });
  it('does not reserve an empty header inside an existing timeline shell', () => {
    const markup = renderToStaticMarkup(createElement(ToolPreviewBodyProvider, { value: true },
      createElement(StandardToolPreview, { fallbackTitle: 'Inspect pinned chats', summary: 'Completed' })));
    expect(markup).toContain('data-standard-tool-preview');
    expect(markup).not.toContain('border-b');
    expect(markup).not.toContain('data-tool-preview-header');
  });
});
