import {
  getSessionMediaIdentitiesFromMarkdown,
  getSessionMediaIdentity,
} from './markdownMediaIdentity';

describe('rendered Markdown media identity', () => {
  const asset = '/session-assets/agent/session/screenshots/result.png';

  it('recognizes an inline image matching completion proof', () => {
    expect(getSessionMediaIdentitiesFromMarkdown(`Finished. ![Result](${asset})`)).toEqual(
      new Set([asset])
    );
  });

  it('matches signed and absolute aliases while preserving agent/session scope', () => {
    const identities = getSessionMediaIdentitiesFromMarkdown(
      `![Result](<https://console.aglit.ai${asset}?token=temporary> "Result")`
    );
    expect(identities.has(getSessionMediaIdentity(asset))).toBe(true);
    expect(identities.has('/session-assets/other/session/screenshots/result.png')).toBe(false);
  });

  it('keeps attachment proof when Markdown only links to an image', () => {
    expect(getSessionMediaIdentitiesFromMarkdown(`[Open result](${asset})`).size).toBe(0);
  });

  it('does not mistake image examples in code for rendered images', () => {
    expect(getSessionMediaIdentitiesFromMarkdown('`![Result](' + asset + ')`')).toEqual(new Set());
    expect(
      getSessionMediaIdentitiesFromMarkdown('```markdown\n![Result](' + asset + ')\n```')
    ).toEqual(new Set());
  });

  it('retains inline session recording detection', () => {
    expect(
      getSessionMediaIdentitiesFromMarkdown('[Video](/session-assets/agent/session/result.mp4)')
    ).toEqual(new Set(['/session-assets/agent/session/result.mp4']));
  });
});
