import { WEB_CHAT_DOCK_ROW_CLASS_NAME, WEB_CHAT_DOCK_SCROLL_CLASS_NAME } from './webChatDockLayout';

describe('web chat dock overflow layout', () => {
  it('keeps right alignment off the scroll container so left overflow stays reachable', () => {
    expect(WEB_CHAT_DOCK_SCROLL_CLASS_NAME).toContain('overflow-x-auto');
    expect(WEB_CHAT_DOCK_SCROLL_CLASS_NAME).toContain('flex');
    expect(WEB_CHAT_DOCK_SCROLL_CLASS_NAME).not.toContain('min-[900px]:flex');
    expect(WEB_CHAT_DOCK_SCROLL_CLASS_NAME).not.toContain('justify-end');
    expect(WEB_CHAT_DOCK_ROW_CLASS_NAME).toContain('ml-auto');
    expect(WEB_CHAT_DOCK_ROW_CLASS_NAME).toContain('min-w-max');
  });
});
