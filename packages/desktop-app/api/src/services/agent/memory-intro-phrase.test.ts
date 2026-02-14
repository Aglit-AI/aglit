import { buildIntroPhraseFromMemory } from './memory-intro-phrase';

describe('buildIntroPhraseFromMemory', () => {
  it('builds an intro phrase from plain memory text', () => {
    const phrase = buildIntroPhraseFromMemory(
      'User prefers concise changelogs and short release notes.'
    );
    expect(phrase).toBe(
      'Welcome back. I remember User prefers concise changelogs and short release notes.'
    );
  });

  it('normalizes bullet-style memory lines', () => {
    const phrase = buildIntroPhraseFromMemory(
      '- Preference: Keep PR summaries short and actionable.'
    );
    expect(phrase).toBe('Welcome back. I remember Keep PR summaries short and actionable.');
  });

  it('converts first-person wording into second-person context', () => {
    const phrase = buildIntroPhraseFromMemory(
      'I prefer keyboard shortcuts over mouse-heavy flows.'
    );
    expect(phrase).toBe(
      'Welcome back. I remember that you prefer keyboard shortcuts over mouse-heavy flows.'
    );
  });

  it('returns null when memory text is empty', () => {
    expect(buildIntroPhraseFromMemory('   ')).toBeNull();
  });

  it('caps phrase length to a safe UI size', () => {
    const longMemory =
      'Preference: ' +
      Array.from({ length: 60 }, () => 'optimize')
        .join(' ')
        .trim();
    const phrase = buildIntroPhraseFromMemory(longMemory);
    expect(phrase).toBeTruthy();
    expect((phrase || '').length).toBeLessThanOrEqual(180);
  });
});
