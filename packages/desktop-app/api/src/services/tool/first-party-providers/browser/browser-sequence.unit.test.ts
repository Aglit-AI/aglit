import { runBrowserSequence } from './browser-sequence';
const ok = (result = {}) => ({ content: [], structuredContent: { result }, isError: false });
describe('browser workflow execution', () => {
  it('rejects unknown fields anywhere before performing any action', async () => {
    const invoke = jest.fn(async () => ok());
    await expect(
      runBrowserSequence(
        'validation',
        {
          sequence_id: 's',
          steps: [
            { action: 'click', tab_id: 1, role: 'button', name: 'Save' },
            { action: 'get_state', tab_id: 1, agentId: 'other' } as any,
          ],
        },
        invoke
      )
    ).rejects.toThrow('Unknown sequence field');
    expect(invoke).not.toHaveBeenCalled();
  });
  it('reuses completed invocations without repeating a submission', async () => {
    const invoke = jest.fn(async () => ok());
    const input = {
      sequence_id: 'submit',
      steps: [{ action: 'click' as const, tab_id: 1, selector: '#submit' }],
    };
    await runBrowserSequence('once', input, invoke);
    await runBrowserSequence('once', input, invoke);
    expect(invoke).toHaveBeenCalledTimes(1);
    await expect(
      runBrowserSequence('once', { ...input, steps: [{ action: 'get_state', tab_id: 1 }] }, invoke)
    ).rejects.toThrow('different steps');
  });
  it('keeps named tabs bound to their caller session', async () => {
    const invoke = jest.fn(async () => ({
      content: [],
      structuredContent: { target: { tabId: 42 } },
    }));
    await runBrowserSequence(
      'owner',
      {
        sequence_id: 'open',
        steps: [{ action: 'open_tab', url: 'https://example.com', save_tab_as: 'portal' }],
      },
      invoke
    );
    const other = await runBrowserSequence(
      'other',
      { sequence_id: 'read', steps: [{ action: 'get_state', tab_name: 'portal' }] },
      invoke
    );
    expect(other.isError).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(1);
    await runBrowserSequence(
      'owner',
      { sequence_id: 'read', steps: [{ action: 'get_state', tab_name: 'portal' }] },
      invoke
    );
    expect(invoke).toHaveBeenLastCalledWith(expect.objectContaining({ tabId: 42 }));
  });
  it('does not click an ambiguous semantic target', async () => {
    const invoke = jest.fn(async () =>
      ok({
        elements: [
          { role: 'button', name: 'Save' },
          { role: 'button', name: 'Save' },
        ],
      })
    );
    const r = await runBrowserSequence(
      'ambiguous',
      { sequence_id: 's', steps: [{ action: 'click', tab_id: 1, role: 'button', name: 'Save' }] },
      invoke
    );
    expect(r.isError).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith(expect.objectContaining({ action: 'get_state' }));
  });
  it('stops after an uncertain mutation and never repeats it on retry', async () => {
    const invoke = jest.fn(async () => ({
      content: [{ type: 'text' as const, text: 'Native host timeout' }],
      isError: true,
    }));
    const input = {
      sequence_id: 'timeout',
      steps: [
        { action: 'click' as const, tab_id: 1, selector: '#submit' },
        { action: 'screenshot' as const, tab_id: 1 },
      ],
    };
    expect((await runBrowserSequence('timeout', input, invoke)).isError).toBe(true);
    await runBrowserSequence('timeout', input, invoke);
    expect(invoke).toHaveBeenCalledTimes(1);
  });
  it('refuses password fields before typing', async () => {
    const invoke = jest.fn(async () =>
      ok({ elements: [{ role: 'textbox', name: 'Password', sensitive: true, id: 'x' }] })
    );
    const r = await runBrowserSequence(
      'secret',
      {
        sequence_id: 's',
        steps: [{ action: 'fill', tab_id: 1, role: 'textbox', name: 'Password', text: 'sample' }],
      },
      invoke
    );
    expect(r.isError).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

it('stops before submission when replacement typing leaves the wrong value', async () => {
  const invoke = jest.fn(async (_args: Record<string, unknown>) =>
    ok({ elements: [{ id: 'id', role: 'textbox', name: 'License', value: 'oldnew' }] })
  );
  const input = {
    sequence_id: 'replace',
    steps: [
      {
        action: 'fill' as const,
        tab_id: 1,
        role: 'textbox',
        name: 'License',
        text: 'new',
        timeout_ms: 100,
      },
      { action: 'press_key' as const, tab_id: 1, key: 'Enter' as const },
    ],
  };
  expect((await runBrowserSequence('replacement-failure', input, invoke)).isError).toBe(true);
  expect(invoke.mock.calls.some(([args]) => (args as any)?.action === 'press_key')).toBe(false);
  expect(invoke.mock.calls.filter(([args]) => (args as any)?.action === 'type_text')).toHaveLength(
    1
  );
});

it('accepts an explicitly expected input mask and submits only after matching it', async () => {
  let value = '';
  const invoke = jest.fn(async (args: Record<string, unknown>) => {
    if (args.action === 'type_text') value = '027-809023';
    return ok({ elements: [{ id: 'permit', role: 'textbox', name: 'Permit', value }] });
  });
  const r = await runBrowserSequence(
    'formatted-input',
    {
      sequence_id: 'masked',
      steps: [
        {
          action: 'fill',
          tab_id: 1,
          role: 'textbox',
          name: 'Permit',
          text: '027809023',
          expect_value: '027-809023',
          timeout_ms: 100,
        },
        { action: 'press_key', tab_id: 1, key: 'Enter' },
      ],
    },
    invoke
  );
  expect(r.isError).toBe(false);
  expect(invoke.mock.calls.filter(([args]) => args.action === 'type_text')).toHaveLength(1);
  expect(invoke.mock.calls.some(([args]) => args.action === 'press_key')).toBe(true);
});
