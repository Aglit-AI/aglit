import { createAuthenticatedUserAuthor, withMessageSenderContext } from './message-sender-context';

it('builds persisted author metadata only from an authenticated sender email', () => {
  expect(createAuthenticatedUserAuthor(' allen@aglit.ai ')).toEqual({
    kind: 'user',
    id: 'allen@aglit.ai',
    displayName: 'Allen',
  });
  expect(createAuthenticatedUserAuthor('')).toBeNull();
  expect(createAuthenticatedUserAuthor(undefined)).toBeNull();
});

it('distinguishes a manager sender from the human requester', () => {
  const result = withMessageSenderContext(
    'Check the device',
    { displayName: 'Mike', role: 'manager' },
    'allen@example.com'
  );
  expect(result).toContain('"sender":{"kind":"agent","name":"Mike","role":"manager"}');
  expect(result).toContain('"originalRequester":{"kind":"user","email":"allen@example.com"}');
  expect(result.endsWith('Check the device')).toBe(true);
});
it('does not impersonate the requester when the sender is unknown', () => {
  expect(withMessageSenderContext('Check', undefined, 'allen@example.com')).toContain(
    '"sender":{"kind":"unknown"}'
  );
});
it('uses the authenticated human sender independently of the original requester', () => {
  const result = withMessageSenderContext(
    'Check',
    undefined,
    'allen@example.com',
    'other@example.com'
  );
  expect(result).toContain('"sender":{"kind":"user","email":"other@example.com"}');
});
