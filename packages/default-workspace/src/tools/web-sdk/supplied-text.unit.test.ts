import { resolveSuppliedText } from './supplied-text';

describe('resolveSuppliedText', () => {
  it('preserves whitespace and terminal punctuation exactly', () => {
    const prompt = '  Period. Question? Exclamation! Colon: semicolon; comma,  ';
    expect(resolveSuppliedText({ prompt }, 'prompt', 'message')).toBe(prompt);
  });

  it('uses the first nonblank supplied alias without trimming it', () => {
    const message = '  Keep this message.  ';
    expect(resolveSuppliedText({ prompt: '   ', message }, 'prompt', 'message')).toBe(message);
  });

  it('returns an empty string when no supplied alias has content', () => {
    expect(resolveSuppliedText({ prompt: '   ' }, 'prompt', 'message')).toBe('');
  });
});
