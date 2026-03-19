/// <reference types="jest" />

import { listToolIdentifierCandidates } from './tool-identifier-candidates';

describe('tool-identifier-candidates', () => {
  it('includes managed-import stripped custom tool ids', () => {
    const candidates = listToolIdentifierCandidates('importec0a6040bd_custom_web_instagram');

    expect(candidates).toEqual(
      expect.arrayContaining(['importec0a6040bd_custom_web_instagram', 'custom_web_instagram'])
    );
  });

  it('includes mcp suffix and provider suffix candidates', () => {
    const candidates = listToolIdentifierCandidates('mcp__aglit-importabc123__custom_web_grok');

    expect(candidates).toEqual(
      expect.arrayContaining(['mcp__aglit-importabc123__custom_web_grok', 'custom_web_grok'])
    );
  });

  it('does not emit duplicate identifiers', () => {
    const candidates = listToolIdentifierCandidates('CUSTOM_WEB_CHATGPT');
    const lowered = candidates.map(candidate => candidate.toLowerCase());
    const unique = new Set(lowered);

    expect(unique.size).toBe(lowered.length);
  });
});
