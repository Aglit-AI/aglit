import { devChatDocumentRequest } from './devChatDocumentRequest';

it('serves the application for browser chat navigation', () => {
  expect(devChatDocumentRequest({ method: 'GET', headers: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } })).toBe('/index.html');
});
it.each([
  { method: 'GET', headers: { accept: 'application/json' } },
  { method: 'GET', headers: { accept: 'text/event-stream' } },
  { method: 'POST', headers: { accept: 'text/html' } },
  { method: 'GET', headers: {} },
])('preserves API transport for %j', request => {
  expect(devChatDocumentRequest(request)).toBeUndefined();
});
