import { createBrowserSequenceInvoker, runBrowserSequence } from './browser-sequence';

const read = (elements: any[], visibleText = '') => ({
  content: [],
  structuredContent: { result: { elements, visibleText } },
});

describe('browser sequence feedback and streams', () => {
  it('uses fresh action state to verify a fill and target the next action without redundant reads', async () => {
    const invoke = jest.fn(async (args: Record<string, unknown>) => {
      if (args.action === 'get_state')
        return read([{ id: 'before', role: 'textbox', name: 'Email', value: '' }]);
      if (args.action === 'type_text')
        return {
          content: [],
          structuredContent: {
            state: {
              elements: [
                {
                  id: 'after-fill',
                  role: 'textbox',
                  name: 'Email',
                  value: 'person@example.com',
                },
                { id: 'send', role: 'button', name: 'Send' },
              ],
            },
            target: { tabId: 42, windowId: 'window', streamId: 'browser-42' },
          },
        };
      return {
        content: [],
        structuredContent: {
          state: { elements: [], visibleText: 'Invitation sent' },
        },
      };
    });
    const result = await runBrowserSequence(
      'feedback',
      {
        sequence_id: 'fill-send',
        steps: [
          {
            action: 'fill',
            tab_id: 42,
            role: 'textbox',
            name: 'Email',
            text: 'person@example.com',
          },
          {
            action: 'click',
            tab_id: 42,
            role: 'button',
            name: 'Send',
            expect_text: 'Invitation sent',
          },
        ],
      },
      invoke
    );
    expect(result.isError).toBe(false);
    expect(invoke.mock.calls.map(([args]) => args.action)).toEqual([
      'get_state',
      'type_text',
      'click',
    ]);
    expect(invoke).toHaveBeenLastCalledWith(
      expect.objectContaining({
        elementId: 'send',
        skipPostActionPreview: true,
      })
    );
    expect(result._meta).toMatchObject({
      previewKind: 'live_stream',
      tabId: 42,
      streamId: 'browser-42',
    });
  });

  it('polls again when action feedback has not reached the expected condition', async () => {
    let polls = 0;
    const invoke = jest.fn(async (args: Record<string, unknown>) => {
      if (args.action === 'click')
        return {
          content: [],
          structuredContent: {
            state: { elements: [], visibleText: 'Sending' },
          },
        };
      polls++;
      return read([], polls === 1 ? 'Sending' : 'Sent');
    });
    const result = await runBrowserSequence(
      'condition-feedback',
      {
        sequence_id: 'pending',
        steps: [
          {
            action: 'click',
            tab_id: 42,
            selector: '#send',
            expect_text: 'Sent',
            timeout_ms: 1000,
          },
        ],
      },
      invoke
    );
    expect(result.isError).toBe(false);
    expect(invoke.mock.calls.filter(([args]) => args.action === 'click')).toHaveLength(1);
    expect(polls).toBe(2);
  });

  it('drops the prior tab stream and state if a later tab fails', async () => {
    const invoke = jest.fn(async (args: Record<string, unknown>) =>
      args.tabId === 1
        ? {
            ...read([], 'First tab'),
            _meta: {
              tabId: 1,
              streamId: 'first-stream',
              windowId: 'first-window',
            },
          }
        : { content: [], isError: true }
    );
    const result = await runBrowserSequence(
      'target-switch',
      {
        sequence_id: 'switch',
        steps: [
          { action: 'get_state', tab_id: 1 },
          { action: 'get_state', tab_id: 2 },
        ],
      },
      invoke
    );
    expect(result.isError).toBe(true);
    expect(result._meta).toMatchObject({ tabId: 2 });
    expect(result._meta).not.toHaveProperty('streamId');
    expect((result.structuredContent as any).state).toEqual({});
  });

  it('starts one live surface on an existing tab and reuses it for intermediate actions', async () => {
    const invoke = jest.fn(async () => read([]));
    const controlled = createBrowserSequenceInvoker(invoke);
    await controlled({ action: 'get_state', tabId: 42, captureFrame: false });
    await controlled({
      action: 'click',
      tabId: 42,
      selector: '#send',
      skipPostActionPreview: true,
    });
    await controlled({ action: 'get_state', tabId: 42, captureFrame: false });
    expect(invoke.mock.calls).toEqual([
      [{ action: 'get_state', tabId: 42, captureFrame: true }],
      [
        {
          action: 'click',
          tabId: 42,
          selector: '#send',
          skipPostActionPreview: true,
        },
      ],
      [{ action: 'get_state', tabId: 42, captureFrame: false }],
    ]);
  });

  it('does not submit if the initial tab read fails or cancellation arrives during preparation', async () => {
    const failed = jest.fn(async () => ({ content: [], isError: true }));
    expect(
      (
        await createBrowserSequenceInvoker(failed)({
          action: 'click',
          tabId: 42,
        })
      ).isError
    ).toBe(true);
    expect(failed).toHaveBeenCalledTimes(1);
    const controller = new AbortController();
    const cancelled = jest.fn(async () => {
      controller.abort();
      return read([]);
    });
    await expect(
      createBrowserSequenceInvoker(cancelled, controller.signal)({ action: 'click', tabId: 42 })
    ).rejects.toThrow('cancelled');
    expect(cancelled).toHaveBeenCalledTimes(1);
  });
});
