import {
  consumeBackgroundMessageAuthor,
  retainBackgroundMessageAuthor,
  releaseBackgroundMessageAuthor,
} from './background-message-author';
const scope = {
  agentId: 'mike',
  sessionId: 'chat-1',
  body: { sessionId: 'chat-1', message: 'hello' },
};
describe('background message attribution', () => {
  afterEach(() => jest.restoreAllMocks());
  it('retains a verified sender through the JSON acknowledgement handoff exactly once', () => {
    const ticket = retainBackgroundMessageAuthor(scope, 'user@example.com');
    expect(
      consumeBackgroundMessageAuthor(JSON.parse(JSON.stringify(scope)), ticket, '127.0.0.1')
    ).toBe('user@example.com');
    expect(consumeBackgroundMessageAuthor(scope, ticket, '127.0.0.1')).toBeNull();
  });
  it.each([
    { ...scope, agentId: 'eglit' },
    { ...scope, sessionId: 'chat-2' },
    { ...scope, body: { ...scope.body, message: 'changed' } },
  ])('rejects changed destination or message: %j', other => {
    const ticket = retainBackgroundMessageAuthor(scope, 'user@example.com');
    expect(consumeBackgroundMessageAuthor(other, ticket, '::1')).toBeNull();
    expect(consumeBackgroundMessageAuthor(scope, ticket, '::1')).toBeNull();
  });
  it('does not accept public callers, raw email headers, or unknown tickets', () => {
    const ticket = retainBackgroundMessageAuthor(scope, 'user@example.com');
    expect(consumeBackgroundMessageAuthor(scope, ticket, '192.0.2.1')).toBeNull();
    expect(consumeBackgroundMessageAuthor(scope, 'user@example.com', '127.0.0.1')).toBeNull();
    expect(consumeBackgroundMessageAuthor(scope, ['forged'], '127.0.0.1')).toBeNull();
    releaseBackgroundMessageAuthor(ticket);
    expect(consumeBackgroundMessageAuthor(scope, ticket, '127.0.0.1')).toBeNull();
  });
  it('expires unused provenance and never manufactures an anonymous identity', () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1000);
    const ticket = retainBackgroundMessageAuthor(scope, 'user@example.com');
    clock.mockReturnValue(31000);
    expect(consumeBackgroundMessageAuthor(scope, ticket, '::ffff:127.0.0.1')).toBeNull();
    expect(retainBackgroundMessageAuthor(scope, undefined)).toBeNull();
    expect(retainBackgroundMessageAuthor(scope, ' ')).toBeNull();
  });
  it('bounds outstanding handoffs and releases capacity without borrowing another sender', () => {
    const tickets: string[] = [];
    for (let i = 0; i < 256; i++) {
      const ticket = retainBackgroundMessageAuthor(scope, `user${i}@example.com`);
      expect(ticket).not.toBeNull();
      tickets.push(ticket!);
    }
    expect(retainBackgroundMessageAuthor(scope, 'overflow@example.com')).toBeNull();
    tickets.forEach(releaseBackgroundMessageAuthor);
    const ticket = retainBackgroundMessageAuthor(scope, 'next@example.com');
    expect(consumeBackgroundMessageAuthor(scope, ticket, '127.0.0.1')).toBe('next@example.com');
  });
});
