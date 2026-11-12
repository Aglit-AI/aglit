/// <reference types="jest" />
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';
import { fireEvent, render, screen } from '@testing-library/react';
import { ToolLiveStreamPreview } from './ToolLiveStreamPreview';
import { openStreamAuditTarget } from '../multi-chat/streamAuditNavigation';

const mockStreams: Record<string, Record<string, any>> = {};

jest.mock('@/i18n', () => ({ useTypedTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('electron-log/renderer', () => ({ info: jest.fn() }));
jest.mock('../../../stores/liveStreamStore', () => ({
  useLiveStreamStore: (selector: any) => selector({ streams: mockStreams, terminalChunks: {} }),
  isFileStream: () => false,
  isTerminalStream: () => false,
}));
jest.mock('../../shared/ExpandableSecureMedia', () => ({
  ExpandableSecureImage: ({ onActivate }: any) => require('react').createElement('button', {
    onClick: onActivate,
  }, 'Saved target'),
  openExpandableMediaDialog: jest.fn(),
}));
jest.mock('../multi-chat/streamAuditNavigation', () => ({ openStreamAuditTarget: jest.fn() }));
jest.mock('./useVisualStreamInteraction', () => ({
  getVisualStreamType: (_appId: string, type: string) => type,
}));
jest.mock('../../shared/SecureMedia', () => ({ fetchTextWithSignedHeaders: jest.fn() }));
jest.mock('../shared/ToolPillIcon', () => ({ ToolPillIcon: () => null }));
jest.mock('./LazyTerminalStreamView', () => ({ TerminalStreamView: () => null }));

describe('closed stream previews', () => {
  beforeEach(() => {
    Object.keys(mockStreams).forEach(key => delete mockStreams[key]);
    jest.clearAllMocks();
  });

  it('activates a saved native browser target with its original owner and device', () => {
    const stream = {
      streamId: 'native-browser', type: 'browser', appId: 'com.google.Chrome',
      sessionId: 'original-session', employeeId: 'original-owner',
      registeredDeviceId: 'original-device', status: 'ended', frames: [],
      captureTransport: 'native-screenshot-frames',
    };
    mockStreams[stream.sessionId] = { [stream.streamId]: stream };
    render(createElement(ToolLiveStreamPreview, {
      streamId: stream.streamId, streamSessionId: stream.sessionId,
      frameSrc: '/retained-native-frame.png',
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Saved target' }));
    expect(openStreamAuditTarget).toHaveBeenCalledWith(expect.objectContaining({
      stream, employeeId: 'original-owner', sessionId: 'original-session',
      deviceId: 'original-device',
    }));
  });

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
