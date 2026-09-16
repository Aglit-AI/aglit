/// <reference types="jest" />

import { CdpBrowserAutomationService } from './cdp-browser-automation-service';

describe('CdpBrowserAutomationService', () => {
  it('dispatches full per-character key lifecycle in order', async () => {
    const events: string[] = [];

    await CdpBrowserAutomationService.runCdpTypingSequence({
      text: 'ab',
      dispatchKeyEvent: async params => {
        events.push(`${params.type}:${params.key}:${params.text ?? ''}`);
      },
      keyDelayMs: 0,
      keyDelayJitterMs: 0,
    });

    expect(events).toEqual([
      'rawKeyDown:a:',
      'char:a:a',
      'keyUp:a:',
      'rawKeyDown:b:',
      'char:b:b',
      'keyUp:b:',
    ]);
  });

  it('uses keyboard virtual-key codes for punctuation instead of colliding control codes', async () => {
    const events: Array<{ type: string; key: string; code: string; keyCode: number }> = [];

    await CdpBrowserAutomationService.runCdpTypingSequence({
      text: 'allen@aglit.ai',
      dispatchKeyEvent: async params => {
        events.push({
          type: params.type,
          key: params.key,
          code: params.code,
          keyCode: params.windowsVirtualKeyCode,
        });
      },
    });

    expect(events.filter(event => event.type === 'rawKeyDown' && event.key === '.')).toEqual([
      { type: 'rawKeyDown', key: '.', code: 'Period', keyCode: 190 },
    ]);
    expect(events.filter(event => event.type === 'rawKeyDown' && event.key === '@')).toEqual([
      { type: 'rawKeyDown', key: '@', code: 'Digit2', keyCode: 50 },
    ]);
  });

  it('applies inter-key delays with jitter during per-character typing', async () => {
    const delays: number[] = [];

    await CdpBrowserAutomationService.runCdpTypingSequence({
      text: 'abc',
      dispatchKeyEvent: async () => undefined,
      keyDelayMs: 7,
      keyDelayJitterMs: 3,
      random: () => 0.5,
      sleep: async delayMs => {
        delays.push(delayMs);
      },
    });

    expect(delays).toEqual([9, 9, 9]);
  });

  it('stops typing when cancellation is requested mid-sequence', async () => {
    const events: string[] = [];
    let cancelled = false;

    await expect(
      CdpBrowserAutomationService.runCdpTypingSequence({
        text: 'ab',
        dispatchKeyEvent: async params => {
          events.push(`${params.type}:${params.key}`);
          if (events.length >= 3) {
            cancelled = true;
          }
        },
        throwIfCancelled: () => {
          if (cancelled) {
            throw new Error('cancelled');
          }
        },
      })
    ).rejects.toThrow('cancelled');

    expect(events).toEqual(['rawKeyDown:a', 'char:a', 'keyUp:a']);
  });

  it('uses dispatchText when provided to send ordered text chunks in one step', async () => {
    const textChunks: string[] = [];
    const keyEvents: string[] = [];

    await CdpBrowserAutomationService.runCdpTypingSequence({
      text: 'hello world',
      dispatchText: async textChunk => {
        textChunks.push(textChunk);
      },
      dispatchKeyEvent: async params => {
        keyEvents.push(params.type);
      },
      keyDelayMs: 0,
      keyDelayJitterMs: 0,
    });

    expect(textChunks).toEqual(['hello world']);
    expect(keyEvents).toEqual([]);
  });

  it.each(['Meta', 'Control'])(
    'dispatches native paste then Escape in order for %s',
    async modifier => {
      const events: Array<{ type: string; key: string; commands?: string[] }> = [];

      await CdpBrowserAutomationService.runCdpTypingSequence({
        text: `<${modifier}+v><Escape>`,
        dispatchKeyEvent: async params => {
          events.push({ type: params.type, key: params.key, commands: params.commands });
        },
      });

      expect(events).toEqual([
        { type: 'rawKeyDown', key: 'V', commands: ['paste'] },
        { type: 'keyUp', key: 'V', commands: undefined },
        { type: 'rawKeyDown', key: 'Escape', commands: undefined },
        { type: 'keyUp', key: 'Escape', commands: undefined },
      ]);
    }
  );

  it.each(['v', '<Meta+Shift+v>', '<Control+Alt+v>'])(
    'does not turn %s into a plain native paste',
    async text => {
      const commands: string[][] = [];
      await CdpBrowserAutomationService.runCdpTypingSequence({
        text,
        dispatchKeyEvent: async params => {
          if (params.commands) commands.push(params.commands);
        },
      });
      expect(commands).toEqual([]);
    }
  );

  it('sends an explicit CDP selectAll editing command before clearing', async () => {
    const events: Array<{ key: string; commands?: string[] }> = [];

    await CdpBrowserAutomationService.runCdpTypingSequence({
      text: 'x',
      clearBeforeType: true,
      dispatchKeyEvent: async params => {
        events.push({ key: params.key, commands: params.commands });
      },
    });

    expect(events[0]).toEqual({ key: 'A', commands: ['selectAll'] });
    expect(events.some(event => event.key === 'Backspace')).toBe(true);
  });
});
