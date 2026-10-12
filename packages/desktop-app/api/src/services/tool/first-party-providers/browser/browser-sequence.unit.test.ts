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

describe('explicit read-only browser waits', () => {
  it.each([
    { action: 'wait_for_text', tab_id: 1 },
    { action: 'wait_for_text', tab_id: 1, text: '' },
    { action: 'wait_for_value', tab_id: 1, role: 'textbox', name: 'License' },
    { action: 'wait_for_text', tab_id: 1, text: 'Ready', value: 'extra' },
    { action: 'wait_for', tab_id: 1, expect_text: 'Ready' },
    { action: 'wait_for_text', tab_id: 1, text: 'Ready', timeout_ms: 100.5 },
  ])('rejects invalid wait before any earlier side effect: %j', async step => {
    const invoke = jest.fn(async () => ok());
    await expect(
      runBrowserSequence(
        'invalid-waits',
        {
          sequence_id: 'invalid',
          steps: [{ action: 'click', tab_id: 1, selector: '#submit' }, step as any],
        },
        invoke
      )
    ).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });
  it('polls delayed visible text using only reads and returns the matching state', async () => {
    let reads = 0;
    const invoke = jest.fn(async () =>
      ok({ visibleText: ++reads < 3 ? 'Loading' : 'License found' })
    );
    const r = await runBrowserSequence(
      'delayed-text',
      {
        sequence_id: 'text',
        steps: [{ action: 'wait_for_text', tab_id: 1, text: 'License found', timeout_ms: 1000 }],
      },
      invoke
    );
    expect(r.isError).toBe(false);
    expect(r.structuredContent).toMatchObject({ state: { visibleText: 'License found' } });
    expect(invoke.mock.calls.length).toBe(3);
    for (const [args] of invoke.mock.calls as unknown as [Record<string, unknown>][])
      expect(args.action).toBe('get_state');
  });
  it('waits for exact masked values rather than a substring', async () => {
    let reads = 0;
    const invoke = jest.fn(async () =>
      ok({
        elements: [
          { role: 'textbox', name: 'Permit', value: ++reads < 3 ? '027809023' : '027-809023' },
        ],
      })
    );
    const r = await runBrowserSequence(
      'masked-wait',
      {
        sequence_id: 'value',
        steps: [
          {
            action: 'wait_for_value',
            tab_id: 1,
            role: 'textbox',
            name: 'Permit',
            value: '027-809023',
            timeout_ms: 1000,
          },
        ],
      },
      invoke
    );
    expect(r.isError).toBe(false);
    expect(invoke).toHaveBeenCalledTimes(3);
  });
  it('allows waiting for an empty field value', async () => {
    const invoke = jest.fn(async () =>
      ok({ elements: [{ role: 'textbox', name: 'Permit', value: '' }] })
    );
    const r = await runBrowserSequence(
      'empty-wait',
      {
        sequence_id: 'empty',
        steps: [
          { action: 'wait_for_value', tab_id: 1, role: 'textbox', name: 'Permit', value: '' },
        ],
      },
      invoke
    );
    expect(r.isError).toBe(false);
  });
  it('returns latest state on timeout and does not execute the following submission', async () => {
    const invoke = jest.fn(async (_args: Record<string, unknown>) =>
      ok({ visibleText: 'Still loading' })
    );
    const r = await runBrowserSequence(
      'wait-timeout',
      {
        sequence_id: 'timeout',
        steps: [
          { action: 'wait_for_text', tab_id: 1, text: 'Ready', timeout_ms: 100 },
          { action: 'click', tab_id: 1, selector: '#submit' },
        ],
      },
      invoke
    );
    expect(r.isError).toBe(true);
    expect(r.structuredContent).toMatchObject({
      state: { visibleText: 'Still loading' },
      steps: [{ action: 'wait_for_text', error: expect.stringContaining('Timed out') }],
    });
    expect(invoke.mock.calls.every(([args]) => args.action === 'get_state')).toBe(true);
  });
});


it('retains each item screenshot and compact observation in a multi-item native sequence', async () => {
  let submitted = '001', screenshot = 0;
  const invoke = jest.fn(async (args: Record<string, unknown>) => {
    if (args.action === 'press_key') { submitted = '002'; return ok(); }
    if (args.action === 'view') return { content: [], isError: false,
      structuredContent: { result: { imageAssetUri: `asset://proof-${++screenshot}.png`, localScreenshotPath: `/proof/${screenshot}.png` } } };
    return ok({ url: 'https://portal.example/', visibleText: `Result ${submitted}`, elements: [] });
  });
  const result = await runBrowserSequence('proof-batch', { sequence_id: 'proofs', steps: [
    { action: 'wait_for_text', tab_id: 1, text: 'Result 001' }, { action: 'screenshot', tab_id: 1 },
    { action: 'press_key', tab_id: 1, key: 'Enter', expect_text: 'Result 002' }, { action: 'screenshot', tab_id: 1 }
  ] }, invoke);
  expect(result.isError).toBe(false);
  const data = result.structuredContent as any;
  expect(data.steps.filter((step: any) => step.action === 'screenshot')).toMatchObject([
    { proof: { assetUri: 'asset://proof-1.png' }, localScreenshotPath: '/proof/1.png', observedState: { visibleText: 'Result 001' } },
    { proof: { assetUri: 'asset://proof-2.png' }, localScreenshotPath: '/proof/2.png', observedState: { visibleText: 'Result 002' } }
  ]);
  expect(data.localScreenshotPath).toBe('/proof/2.png');
  expect(invoke.mock.calls.filter(([args]) => args.action === 'get_state')).toHaveLength(2);
});
