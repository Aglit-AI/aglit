jest.mock('./generated/args.js', () => ({ resolveToolInput: jest.fn(() => ({})) }));

import {
  unwrapToolResult,
  readToolResultString,
  readToolResultArray,
  readToolResultPath,
} from './runtime';
import { autoCompleteGoogleSignIn } from '../shared/google-login-auto';

const nativeResult = (action: string, result: unknown, success = true) => ({
  data: {
    result: {
      content: [{ type: 'text', text: '[USER BARGE-IN] Please give a status update.' }],
      structuredContent: { action, success, target: { tabId: 123 }, result },
      _meta: {
        tabId: 123,
        resourceHint: 'Preserve this hint',
        previewPayload: { label: 'Live browser' },
      },
    },
  },
});

describe('custom tools consume native browser structured results', () => {
  it.each([null, false, 0, ['a'], { host: 'accounts.google.com' }])(
    'exposes execute_javascript return values without changing the MCP envelope: %j',
    value => {
      const input = nativeResult('execute_javascript', {
        stdout: '',
        result: value,
        success: true,
      });
      const output = unwrapToolResult(input)!;
      expect(output.returnValue).toEqual(value);
      expect(output.content).toBe(input.data.result.content);
      expect(output.structuredContent).toBe(input.data.result.structuredContent);
      expect(output.resourceHint).toBe('Preserve this hint');
      expect(output.previewPayload).toEqual({ label: 'Live browser' });
      expect(input.data.result).not.toHaveProperty('returnValue');
    }
  );

  it('exposes page state and treats structured failures as failures', () => {
    const input = nativeResult('get_state', { visibleText: 'Choose an account' }, false);
    const output = unwrapToolResult(input)!;
    expect(output.result).toEqual({ visibleText: 'Choose an account' });
    expect(output.success).toBe(false);
    expect(output.target).toEqual({ tabId: 123 });
  });

  it('preserves legacy results and metadata with explicit outer-field precedence', () => {
    expect(
      unwrapToolResult({
        result: {
          success: false,
          _meta: { success: true, result: { returnValue: { legacy: true } } },
        },
      })
    ).toMatchObject({
      success: false,
      returnValue: { legacy: true },
    });
    expect(unwrapToolResult({ result: { success: true } })).toEqual({ success: true });
    expect(unwrapToolResult(null)).toBeNull();
  });

  it('advances Google account selection using the actual compact browser contract', async () => {
    let ready = false;
    const calls: string[] = [];
    const outcome = await autoCompleteGoogleSignIn({
      target: { tabId: 123 },
      toTargetArgs: target => ({ tabId: target.tabId }),
      reasonPrefix: 'test',
      continueUrl: 'http://localhost/oauth/google/callback',
      isReady: async () => ready,
      login: { preferredEmail: 'user@example.com', timeoutMs: 2500 },
      browserCall: async (action, _args, reason) => {
        calls.push(action);
        if (action === 'click') {
          ready = true;
          return { success: true };
        }
        const value = reason.includes('read auth probe')
          ? {
              host: 'accounts.google.com',
              url: 'https://accounts.google.com/AccountChooser',
              hasChooserOptions: true,
              chooserEmails: ['user@example.com'],
              hasEmailInput: false,
              hasPasswordInput: false,
              challengeDetected: false,
              authSuccessDetected: false,
            }
          : { x: 40, y: 80, selectedEmail: 'user@example.com' };
        return unwrapToolResult(nativeResult('execute_javascript', { result: value }))!;
      },
    });
    expect(outcome.ready).toBe(true);
    expect(outcome.selectedEmail).toBe('user@example.com');
    expect(calls).toEqual(['execute_javascript', 'execute_javascript', 'click']);
  });
});

describe('native result field validation', () => {
  it('preserves empty and multiline strings while rejecting object text', () => {
    expect(readToolResultString('')).toBe('');
    expect(readToolResultString('  line\n')).toBe('  line\n');
    expect(readToolResultString({ text: 'untrusted' })).toBeUndefined();
    expect(readToolResultArray([false, 0, null])).toEqual([false, 0, null]);
    expect(readToolResultArray({ 0: 'not an array' })).toBeUndefined();
  });
  it('reads nested OCR only through valid records without throwing on malformed payloads', () => {
    expect(
      readToolResultPath({ vision: { ocr: { text: 'observed' } } }, 'vision', 'ocr', 'text')
    ).toBe('observed');
    for (const vision of [null, false, [], 'text']) {
      expect(readToolResultPath({ vision }, 'vision', 'ocr', 'text')).toBeUndefined();
    }
  });
});
