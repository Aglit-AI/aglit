/** @jest-environment node */
import { createPublicApiClient } from '../../../../public-api-client/src';

jest.mock(
  '../../../../public-api-client/src/browser-remote-session-manager',
  () => ({
    createPublicApiSecurityManager: jest.fn(),
  })
);

describe('team access client HTTP contract', () => {
  const setup = () => {
    const fetch = jest
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({}) });
    return {
      fetch,
      client: createPublicApiClient({
        baseUrl: 'https://console.aglit.ai',
        fetch,
      }),
    };
  };

  it('reads access with GET and no request body when only teamId is provided', async () => {
    const { client, fetch } = setup();
    await client.invoke('/companies/teams/:teamId/access', {
      teamId: 'aglit-squad',
    });
    expect(fetch).toHaveBeenCalledWith(
      'https://console.aglit.ai/api/companies/teams/aglit-squad/access',
      expect.objectContaining({ method: 'GET', body: undefined })
    );
  });

  it.each([
    {
      action: 'invite' as const,
      value: 'invitee@example.com',
      reason: 'Work with the team',
    },
    {
      action: 'approve_invite' as const,
      value: 'invitee@example.com',
      requestId: 'request-1',
    },
  ])('posts $action with only mutation fields', async (mutation) => {
    const { client, fetch } = setup();
    await client.invoke('/companies/teams/:teamId/access', {
      teamId: 'aglit-squad',
      ...mutation,
    });
    expect(fetch.mock.calls[0][1].method).toBe('POST');
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual(mutation);
  });

  it('accepts an invitation with an empty POST body', async () => {
    const { client, fetch } = setup();
    await client.invoke('/companies/teams/:teamId/accept', {
      teamId: 'aglit-squad',
    });
    expect(fetch.mock.calls[0][1].method).toBe('POST');
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({});
  });
});
