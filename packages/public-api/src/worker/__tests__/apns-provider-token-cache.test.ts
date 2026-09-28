import { createAPNsProviderTokenCache } from '../apns-provider-token-cache';

describe('APNs provider token cache', () => {
  const credentials = { APNS_TEAM_ID: 'team', APNS_KEY_ID: 'key' };

  it('reuses one token across concurrent pushes and refreshes it after 45 minutes', async () => {
    let time = 1_000;
    let generations = 0;
    const getToken = createAPNsProviderTokenCache(() => time);
    const generate = async () => `token-${++generations}`;

    expect(
      await Promise.all([getToken(credentials, generate), getToken(credentials, generate)])
    ).toEqual(['token-1', 'token-1']);
    expect(await getToken(credentials, generate)).toBe('token-1');
    expect(generations).toBe(1);

    time += 45 * 60 * 1_000;
    expect(await getToken(credentials, generate)).toBe('token-2');
    expect(generations).toBe(2);
  });

  it('retries after token generation fails', async () => {
    const getToken = createAPNsProviderTokenCache();
    await expect(
      getToken(credentials, async () => Promise.reject(new Error('sign failed')))
    ).rejects.toThrow('sign failed');
    await expect(getToken(credentials, async () => 'recovered')).resolves.toBe('recovered');
  });
});
