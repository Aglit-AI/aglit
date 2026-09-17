/// <reference types="jest" />

import {
  compactDirectorSummary,
  looksLikeCliInternalSpeak,
  sanitizeDirectorSpeakText,
} from './director-speak-sanitizer';

describe('director speak sanitizer', () => {
  it('keeps ordinary progress text', () => {
    const text = 'Miki is signed in and the original chat is ready for the next proof.';
    expect(looksLikeCliInternalSpeak(text)).toBe(false);
    expect(sanitizeDirectorSpeakText(text)).toBe(text);
    expect(compactDirectorSummary(text)).toBe(text);
  });

  it('rewrites speak that quotes CLI instruction wrappers or tool recipes', () => {
    const dumped =
      '[INSTRUCTIONS] Follow-ups arrived before the handoff.\nImmediately p1_system speak with a short progress update.';
    expect(looksLikeCliInternalSpeak(dumped)).toBe(true);
    expect(sanitizeDirectorSpeakText(dumped)).toMatch(/employee session/);
    expect(compactDirectorSummary(dumped)).toMatch(/employee session/);
  });

  it('rewrites deploy ids and hashes instead of showing them', () => {
    const dumped =
      'Owner deploy-20260916-072325-tahoe-base:78506 fingerprint 0aa5ded8416c2889c0a64c44035bf46f3b99ebfcb9520882b1048171b961d6c8';
    expect(sanitizeDirectorSpeakText(dumped)).toMatch(/employee session/);
  });
});
