/** @jest-environment jsdom */
import { type Root, createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import {
  NewChatSubmissionPreview,
  NewChatSubmissionWindow,
  useNewChatSubmissionPreview,
} from './NewChatSubmissionPreview';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('new chat submission before session initialization', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('presents a windowed first frame with the original turn instead of an empty full-size panel', async () => {
    await act(async () =>
      root.render(
        <NewChatSubmissionWindow
          submission={{
            message: 'My original message',
            attachmentNames: [],
            windowed: true,
            agentName: 'Agle',
          }}
        />
      )
    );
    const window = document.querySelector('[aria-label="Starting chat"]');
    expect(window?.className).toContain('w-[360px]');
    expect(window?.className).toContain('h-[min(480px,calc(100dvh-96px))]');
    expect(window?.textContent).toContain('My original message');
    expect(window?.textContent).toContain('Agle');
    expect(window?.querySelector('[aria-label="Chat is active"]')).not.toBeNull();
  });

  it('shows the submitted message and active state while initialization is pending, once', async () => {
    let resolve!: () => void;
    const initialize = jest.fn(
      () =>
        new Promise<void>(r => {
          resolve = r;
        })
    );
    const openCanonicalChat = jest.fn();
    function Harness() {
      const { pendingSubmission, beginSubmission, endSubmission } = useNewChatSubmissionPreview();
      const send = async () => {
        if (
          !beginSubmission({ message: 'First line\nSecond line', attachmentNames: ['proof.png'] })
        )
          return;
        try {
          await initialize();
          openCanonicalChat();
        } finally {
          endSubmission();
        }
      };
      return (
        <>
          <button onClick={() => void send()}>Send</button>
          {pendingSubmission ? <NewChatSubmissionPreview submission={pendingSubmission} /> : null}
        </>
      );
    }
    await act(async () => root.render(<Harness />));
    await act(async () => {
      host.querySelector('button')!.click();
      host.querySelector('button')!.click();
    });
    expect(host.querySelector('[data-chat-card-kind="user"]')?.textContent).toContain(
      'First line\nSecond line'
    );
    expect(host.textContent).toContain('proof.png');
    expect(host.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('Chat active');
    expect(initialize).toHaveBeenCalledTimes(1);
    expect(openCanonicalChat).not.toHaveBeenCalled();
    await act(async () => resolve());
    expect(openCanonicalChat).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="log"]')).toBeNull();
  });

  it('opens an empty active window immediately for New Chat without inventing a user turn', async () => {
    let controls!: ReturnType<typeof useNewChatSubmissionPreview>;
    function Harness() {
      controls = useNewChatSubmissionPreview();
      return controls.pendingSubmission ? (
        <NewChatSubmissionWindow submission={controls.pendingSubmission} />
      ) : null;
    }
    await act(async () => root.render(<Harness />));
    await act(async () => {
      expect(controls.beginSubmission({ message: '', attachmentNames: [], windowed: true })).toBe(
        true
      );
    });
    const pending = document.querySelector('[aria-label="Starting chat"]');
    expect(pending).not.toBeNull();
    expect(pending?.querySelector('[role="status"]')).not.toBeNull();
    expect(pending?.querySelector('[data-chat-card-kind="user"]')).toBeNull();
    await act(async () => controls.endSubmission());
    expect(document.querySelector('[aria-label="Starting chat"]')).toBeNull();
  });

  it('removes the active preview after a failed initialization and permits retry', async () => {
    let fail!: (error: Error) => void;
    const initialize = jest.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        })
    );
    function Harness() {
      const { pendingSubmission, beginSubmission, endSubmission } = useNewChatSubmissionPreview();
      const send = async () => {
        if (!beginSubmission({ message: 'Retry me', attachmentNames: [] })) return;
        try {
          await initialize();
        } catch {
        } finally {
          endSubmission();
        }
      };
      return (
        <>
          <button onClick={() => void send()}>Send</button>
          {pendingSubmission ? <NewChatSubmissionPreview submission={pendingSubmission} /> : null}
        </>
      );
    }
    await act(async () => root.render(<Harness />));
    await act(async () => host.querySelector('button')!.click());
    expect(host.querySelector('[role="status"]')).not.toBeNull();
    await act(async () => fail(new Error('Offline')));
    expect(host.querySelector('[role="log"]')).toBeNull();
    await act(async () => host.querySelector('button')!.click());
    expect(initialize).toHaveBeenCalledTimes(2);
    await act(async () => fail(new Error('Offline')));
  });

  it('keeps duplicate submission blocked after the preview hands off until dispatch settles', async () => {
    let controls!: ReturnType<typeof useNewChatSubmissionPreview>;
    function Harness() {
      controls = useNewChatSubmissionPreview();
      return controls.pendingSubmission ? (
        <NewChatSubmissionPreview submission={controls.pendingSubmission} />
      ) : null;
    }
    await act(async () => root.render(<Harness />));
    await act(async () => {
      expect(controls.beginSubmission({ message: 'Original', attachmentNames: [] })).toBe(true);
    });
    await act(async () => controls.hideSubmission());
    expect(host.querySelector('[role="log"]')).toBeNull();
    await act(async () => {
      expect(controls.beginSubmission({ message: 'Duplicate', attachmentNames: [] })).toBe(false);
    });
    await act(async () => controls.endSubmission());
    await act(async () => {
      expect(controls.beginSubmission({ message: 'Next turn', attachmentNames: [] })).toBe(true);
    });
    expect(host.textContent).toContain('Next turn');
  });
});
