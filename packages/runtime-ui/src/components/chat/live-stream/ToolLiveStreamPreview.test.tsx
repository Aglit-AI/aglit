/// <reference types="jest" />
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';
import { ToolLiveStreamPreview } from './ToolLiveStreamPreview';

jest.mock('@/i18n', () => ({ useTypedTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('electron-log/renderer', () => ({ info: jest.fn() }));
jest.mock('../../../stores/liveStreamStore', () => ({
  useLiveStreamStore: (selector: any) => selector({ streams: [], terminalChunks: {} }),
  isFileStream: () => false,
  isTerminalStream: () => false,
}));
jest.mock('../../shared/ExpandableSecureMedia', () => ({ ExpandableSecureImage: () => null }));
jest.mock('../../shared/SecureMedia', () => ({ fetchTextWithSignedHeaders: jest.fn() }));
jest.mock('../shared/ToolPillIcon', () => ({ ToolPillIcon: () => null }));
jest.mock('./LazyTerminalStreamView', () => ({ TerminalStreamView: () => null }));

describe('closed stream previews', () => {
  it('retains the result card when the target is gone and has no saved frame', () => {
    const markup = renderToStaticMarkup(createElement(ToolLiveStreamPreview, {
      streamId: 'closed-browser-tab',
      resolveStreamById: () => null,
      emptyFallback: createElement('div', { 'data-result-card': true }, 'Tab closed'),
    }));
    expect(markup).toContain('data-result-card');
    expect(markup).toContain('Tab closed');
  });

  it('keeps existing callers without a fallback empty while waiting for hydration', () => {
    expect(renderToStaticMarkup(createElement(ToolLiveStreamPreview, {
      streamId: 'unhydrated-stream', resolveStreamById: () => null,
    }))).toBe('');
  });
});
