/// <reference types="jest" />
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';
import { isStandardVisualAction, StandardVisualActionPreview } from './StandardVisualActionPreview';

jest.mock('../live-stream/ToolLiveStreamPreview', () => ({
  ToolLiveStreamPreview: (props: any) =>
    createElement(
      'div',
      {
        'data-live-stream': props.streamId,
        'data-session': props.streamSessionId,
        'data-prefer-live': props.preferLiveStreamFrames,
      },
      props.footer
    ),
}));
jest.mock('./screenshot-preview', () => ({
  ScreenshotPreview: () => createElement('div', { 'data-screenshot': true }),
}));
jest.mock('../shared/ToolPillIcon', () => ({ ToolPillIcon: () => null }));

describe('backend-selected live previews', () => {
  it('keeps a result card when a visual action has no screenshot or stream', () => {
    const markup = renderToStaticMarkup(createElement(StandardVisualActionPreview, {
      toolId: 'custom_demo', action: 'perform', args: {},
      presentation: { previewKind: 'live_stream' },
      fallback: createElement('div', { 'data-result-card': true }, 'Completed'),
    }));
    expect(markup).toContain('data-result-card');
    expect(markup).toContain('Completed');
    expect(markup).not.toContain('data-live-stream');
  });
  it('selects a browser sequence from the generated schema before a response exists', () => {
    expect(isStandardVisualAction('p1_browser', 'run_sequence')).toBe(true);
    const markup = renderToStaticMarkup(
      createElement(StandardVisualActionPreview, {
        toolId: 'p1_browser',
        action: 'run_sequence',
        args: { steps: [{ action: 'fill', text: 'Private form input' }] },
        streamId: 'browser-42',
        streamSessionId: 'session',
      })
    );
    expect(markup).toContain('data-live-stream="browser-42"');
    expect(markup).toContain('data-session="session"');
    expect(markup).toContain('data-prefer-live="true"');
    expect(markup).not.toContain('Private form input');
    expect(markup).not.toContain('data-screenshot');
  });
  it('honors audited live presentation for any tool without adding a tool-specific branch', () => {
    expect(
      isStandardVisualAction('custom_demo', 'perform', {
        previewKind: 'live_stream',
      })
    ).toBe(true);
    const markup = renderToStaticMarkup(
      createElement(StandardVisualActionPreview, {
        toolId: 'custom_demo',
        action: 'perform',
        args: {},
        presentation: { previewKind: 'live_stream' },
        streamId: 'exact-stream',
      })
    );
    expect(markup).toContain('data-live-stream="exact-stream"');
    expect(isStandardVisualAction('custom_demo', 'perform')).toBe(false);
  });
});
