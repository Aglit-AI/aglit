import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { AnchoredMenu } from './AnchoredMenu';
import { ApprovalOversightLauncher } from './ApprovalOversightLauncher';

jest.mock('../api/runtime-api', () => ({
  runtimeAPI: {
    listApprovalOversightTargets: jest.fn(async () => ({
      success: true,
      summaries: [{ id: 'chat', agentId: 'agent' }],
      hasMore: false,
    })),
    listApprovalOversight: jest.fn(async () => ({
      items: [
        {
          kind: 'clarification',
          id: 'question',
          deviceId: 'device',
          workspaceId: 'workspace',
          sessionId: 'chat',
          agentId: 'agent',
          question: 'Which project?',
          chatPath: '/original-chat',
        },
      ],
    })),
  },
}));
jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({ t: (key: string) => key }),
}));

it.each([390, 1280])('opens the two request tabs above recent chats at width %i', async width => {
  const originalWidth = window.innerWidth;
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    value: width,
  });
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const closeRecents = jest.fn();
  function RecentChats() {
    const anchor = useRef<HTMLButtonElement>(null);
    return (
      <>
        <button ref={anchor}>Chats</button>
        <AnchoredMenu isOpen anchorRef={anchor} onClose={closeRecents} zIndex={100140}>
          <ApprovalOversightLauncher deviceId="device" agentId="agent" />
        </AnchoredMenu>
      </>
    );
  }
  try {
    await act(async () => root.render(<RecentChats />));
    const warning = document.querySelector<HTMLButtonElement>(
      '[aria-label="Review pending requests"]'
    )!;
    expect(warning.textContent).toBe('');
    await act(async () => warning.click());
    expect(warning.getAttribute('aria-expanded')).toBe('true');
    const overlay = document.querySelector<HTMLElement>('[data-dialog-root]')!;
    expect(Number(overlay.style.zIndex)).toBeGreaterThan(100140);
    const tabs = Array.from(overlay.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(tabs.map(tab => tab.textContent?.trim())).toEqual(['Clarifications', 'Tool approvals']);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(overlay.querySelector('[role="tabpanel"]')?.textContent).toContain('Which project?');
    await act(async () => tabs[1].click());
    expect(tabs[1].getAttribute('aria-selected')).toBe('true');
    expect(overlay.querySelector('[role="tabpanel"]')?.id).toBe('oversight-approvals');
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(document.querySelector('[data-dialog-root]')).toBeNull();
    expect(closeRecents).not.toHaveBeenCalled();
    expect(warning.isConnected).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: originalWidth,
    });
  }
});
