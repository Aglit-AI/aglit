import { codexNativeErrorSummary } from './codex-native-error-summary';

it.each([
  ['stream disconnected before completion: Internal server error private-request-secret', 'Internal server error'],
  ['stream closed before response.completed private-request-secret', 'The model stream ended before completion'],
  ['Encrypted content could not be decrypted: private-request-secret', 'The provider could not decrypt conversation state'],
  ['unknown private-request-secret', 'The model connection was interrupted'],
])('summarizes %s without copying private diagnostics', (message, expected) => {
  expect(codexNativeErrorSummary({ message })).toBe(expected);
});