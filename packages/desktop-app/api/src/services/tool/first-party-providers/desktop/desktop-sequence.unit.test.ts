import { runDesktopSequence } from './desktop-sequence';
describe('desktop bounded sequences', () => {
  it('uses the existing tool callback with the exact window and retains proof', async () => {
    const invoke = jest.fn(async () => ({ content: [{ type: 'text' as const, text: 'proof' }] }));
    const input = {
      sequence_id: 'one',
      window_id: '42',
      steps: [{ action: 'click' as const, x: 1, y: 2 }, { action: 'view' as const }],
    };
    const result = await runDesktopSequence('a', input, invoke);
    await runDesktopSequence('a', input, invoke);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenNthCalledWith(1, {
      action: 'click',
      windowId: '42',
      x: 1,
      y: 2,
      coordinateSystem: 'window',
    });
    expect(result.content).toContainEqual({ type: 'text', text: 'proof' });
  });
  it('validates all steps before input and rejects unobserved long click chains', async () => {
    const invoke = jest.fn();
    await expect(
      runDesktopSequence(
        'b',
        {
          sequence_id: 'bad',
          window_id: '42',
          steps: [
            { action: 'click', x: 1, y: 1 },
            { action: 'click', x: 2, y: 2 },
            { action: 'click', x: 3, y: 3 },
            { action: 'view' },
          ],
        },
        invoke
      )
    ).rejects.toThrow('Inspect');
    expect(invoke).not.toHaveBeenCalled();
  });
});
