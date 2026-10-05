/** @jest-environment jsdom */
import { type Root, createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { NewChatSubmissionPreview, useNewChatSubmissionPreview } from './NewChatSubmissionPreview';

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
});
