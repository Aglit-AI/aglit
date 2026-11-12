/// <reference types="jest" />
import { focusLiveStreamPreviewTarget } from './preview-focus';
import { nativeBrowserUi } from '../../../utils/native-control-ui';
import { p1_browser_useTools } from '../../../generated/tool-client';

jest.mock('../../../utils/native-control-ui', () => ({
  nativeBrowserUi: { browser: jest.fn() }, nativeComputerUi: { desktop: jest.fn() },
}));
jest.mock('../../../generated/tool-client', () => ({
  p1_browser_useTools: { browser: jest.fn() }, p1_computer_useTools: { computer: jest.fn() },
}));
jest.mock('../live-stream/useVisualStreamInteraction', () => ({
  getVisualStreamType: () => 'browser',
}));

const browser = nativeBrowserUi.browser as jest.Mock;
const nativeFocus = p1_browser_useTools.browser as jest.Mock;
const stream = { streamId: 'open-automation-original', appId: 'com.google.Chrome',
  type: 'browser', tabId: '123', windowId: 'snapshot-original',
  captureTransport: 'native-screenshot-frames', employeeId: 'owner', sessionId: 'chat' } as any;

beforeEach(() => jest.clearAllMocks());

test('older native tab aliases recover the exact tab through canonical observation', async () => {
  browser.mockResolvedValue({ success: true });
  await expect(focusLiveStreamPreviewTarget({ stream: { ...stream, streamId: '123' } })).resolves.toBe(true);
  expect(browser).toHaveBeenCalledWith({ action: 'switch_tab', tabId: 123, focus_window: true },
    expect.any(String), expect.objectContaining({ employeeId: 'owner', sessionId: 'chat' }));
  expect(nativeFocus).not.toHaveBeenCalled();
});

test('new native receipts retain exact stream focus and require its matching receipt', async () => {
  nativeFocus.mockResolvedValue({ success: true, data: { success: true, streamId: stream.streamId } });
  await expect(focusLiveStreamPreviewTarget({ stream })).resolves.toBe(true);
  expect(nativeFocus).toHaveBeenCalledWith({ action: 'focus', stream_id: stream.streamId },
    expect.any(String), expect.objectContaining({ employeeId: 'owner', sessionId: 'chat' }));
  expect(browser).not.toHaveBeenCalled();
  nativeFocus.mockResolvedValue({ success: true, data: { success: true, streamId: 'other-stream' } });
  await expect(focusLiveStreamPreviewTarget({ stream })).rejects.toThrow('not confirmed');
});
