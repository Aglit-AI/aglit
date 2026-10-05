import { assertInvitationProxyTarget, invitationProxyCapability } from '../invitation-proxy-guard';
describe('private invitation proxy signing', () => {
  it.each([
    '/remote-access/api/invitation-conversations',
    '/remote-access/api/invitation-conversations/',
    '/remote-access/api/INVITATION-CONVERSATIONS',
    '/remote-access/api/%69nvitation-conversations',
    '/remote-access/api/%2569nvitation-conversations',
  ])('denies generic signing to %s', path => {
    expect(() => assertInvitationProxyTarget('https://runtime.example' + path)).toThrow(
      'Private invitation route'
    );
    expect(() =>
      assertInvitationProxyTarget(
        'https://runtime.example' + path,
        Symbol('approved invitation bootstrap')
      )
    ).toThrow();
  });
  it('allows the code-owned approved capability and preserves ordinary proxy routes', () => {
    expect(() =>
      assertInvitationProxyTarget(
        'https://runtime.example/remote-access/api/invitation-conversations',
        invitationProxyCapability
      )
    ).not.toThrow();
    expect(() =>
      assertInvitationProxyTarget('https://runtime.example/remote-access/api/chats')
    ).not.toThrow();
  });
});
