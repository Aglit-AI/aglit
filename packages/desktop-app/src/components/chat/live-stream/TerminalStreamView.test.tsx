import { describe, expect, it, jest } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';

import {
  findLastAnchorableBufferLine,
  getCompactTerminalPreviewContent,
  scrollToLatestMeaningfulLine,
  trimTrailingInvisibleLines,
} from './TerminalStreamView';

jest.mock('@xterm/xterm/css/xterm.css', () => ({}));
jest.mock('@xterm/addon-fit', () => ({ FitAddon: function FitAddonMock() {} }));
jest.mock('@xterm/addon-unicode11', () => ({
  Unicode11Addon: function Unicode11AddonMock() {},
}));
jest.mock('@xterm/addon-webgl', () => ({ WebglAddon: function WebglAddonMock() {} }));
jest.mock('@xterm/xterm', () => ({ Terminal: function TerminalMock() {} }));

function createMockTerminal(lines: string[], rows = 4) {
  return {
    rows,
    buffer: {
      active: {
        length: lines.length,
        getLine: (index: number) => {
          const text = lines[index];
          if (text === undefined) {
            return undefined;
          }
          return {
            translateToString: () => text,
          };
        },
      },
    },
    scrollToBottom: jest.fn(),
    scrollToLine: jest.fn(),
  } as any;
}

describe('TerminalStreamView helpers', () => {
  it('does not offset compact terminal thumbnails from the left edge', () => {
    const source = fs.readFileSync(path.resolve(__dirname, './TerminalStreamView.tsx'), 'utf8');

    expect(source).not.toContain('padding-left: 4px');
    expect(source).not.toContain('left: 4px !important');
  });

  it('trims trailing invisible lines for compact previews', () => {
    expect(trimTrailingInvisibleLines('echo hello\nhello\n\n')).toBe('echo hello\nhello');
    expect(trimTrailingInvisibleLines('value\n\u001b[0m\n')).toBe('value');
  });

  it('renders the latest readable terminal lines without ANSI formatting in compact previews', () => {
    const lines = Array.from({ length: 14 }, (_, index) => `line ${index + 1}`);
    const content = `\u001b[32m${lines.join('\n')}\u001b[0m\n\n`;

    expect(getCompactTerminalPreviewContent(content)).toBe(lines.slice(-12).join('\n'));
  });

  it('anchors to the previous line when the trailing line is an idle shell prompt', () => {
    const terminal = createMockTerminal([
      'line 1',
      'line 2',
      'line 3',
      'line 4',
      'line 5',
      'line 6',
      'line 7',
      '$ ',
    ]);

    expect(findLastAnchorableBufferLine(terminal)).toEqual({
      anchorLine: 6,
      trailingPromptLine: 7,
    });

    const anchor = scrollToLatestMeaningfulLine(terminal);
    expect(anchor.lastContentLine).toBe(6);
    expect(anchor.trailingPromptLine).toBe(7);
    expect(anchor.targetTop).toBe(3);
    expect(terminal.scrollToLine).toHaveBeenCalledWith(3);
  });

  it('anchors to the last visible line when there is no trailing prompt', () => {
    const terminal = createMockTerminal(['line 1', 'line 2', 'line 3', 'line 4', 'line 5']);

    expect(findLastAnchorableBufferLine(terminal)).toEqual({
      anchorLine: 4,
      trailingPromptLine: null,
    });

    const anchor = scrollToLatestMeaningfulLine(terminal);
    expect(anchor.lastContentLine).toBe(4);
    expect(anchor.trailingPromptLine).toBeNull();
    expect(anchor.targetTop).toBe(1);
    expect(terminal.scrollToLine).toHaveBeenCalledWith(1);
  });

  it('clamps compact upward offsets to line zero for short buffers', () => {
    const terminal = createMockTerminal(['line 1', 'line 2', 'line 3'], 6);

    const anchor = scrollToLatestMeaningfulLine(terminal, { upwardLineOffset: 5 });
    expect(anchor.targetTop).toBe(0);
    expect(anchor.upwardLineOffset).toBe(5);
    expect(terminal.scrollToLine).toHaveBeenCalledWith(0);
  });
});
