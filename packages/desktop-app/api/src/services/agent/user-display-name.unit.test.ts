import { givenNameFromEmail, resolveUserGivenName } from './user-display-name';

describe('resolveUserGivenName', () => {
  it('prefers an explicit first name over email or display name', () => {
    expect(
      resolveUserGivenName({
        firstName: 'Sam',
        name: 'Jordan Lee',
        email: 'allen@aglit.ai',
      })
    ).toBe('Sam');
  });

  it('uses the first token of a display name when first name is missing', () => {
    expect(
      resolveUserGivenName({
        name: 'Jordan Lee',
        email: 'allen@aglit.ai',
      })
    ).toBe('Jordan');
  });

  it('derives a given name from the email local-part', () => {
    expect(resolveUserGivenName({ email: 'allen@aglit.ai' })).toBe('Allen');
    expect(givenNameFromEmail('sam.lee+test@example.com')).toBe('Sam');
  });

  it('does not hardcode a fallback person name', () => {
    expect(resolveUserGivenName({})).toBeUndefined();
    expect(resolveUserGivenName({ email: '123@example.com' })).toBeUndefined();
  });
});
