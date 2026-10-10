import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import {
  clearPublicChatAuthSessionId,
  setPublicChatAuthSessionId,
} from './remoteSessionStorage.ts';

let cookies: Map<string, string>;
let messages: string[];

beforeEach(() => {
  cookies = new Map([['aglit_public_chat_session', 'expired-native-session']]);
  messages = [];
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      location: { protocol: 'https:' },
      localStorage: {
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
      ReactNativeWebView: {
        postMessage: (message: string) => messages.push(message),
      },
    },
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      get cookie() {
        return [...cookies].map(([key, value]) => `${key}=${value}`).join('; ');
      },
      set cookie(value: string) {
        const [pair] = value.split(';');
        const index = pair.indexOf('=');
        const key = pair.slice(0, index);
        if (value.includes('Max-Age=0')) cookies.delete(key);
        else cookies.set(key, pair.slice(index + 1));
      },
    },
  });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'window');
  Reflect.deleteProperty(globalThis, 'document');
});

test('verified login replaces the expired native session before remote bootstrap and notifies native', () => {
  setPublicChatAuthSessionId(' s1.new-signed-session ');
  assert.equal(cookies.get('aglit_public_chat_session'), 's1.new-signed-session');
  assert.deepEqual(
    messages.map(message => JSON.parse(message)),
    [{ type: 'publicAuthSessionId', sessionId: 's1.new-signed-session' }],
  );
});

test('ordinary browser login and a missing bridge retain the fresh session', () => {
  Reflect.deleteProperty(window, 'ReactNativeWebView');
  setPublicChatAuthSessionId('s1.browser-session');
  assert.equal(cookies.get('aglit_public_chat_session'), 's1.browser-session');
});

test('a broken native bridge does not discard the verified browser session', () => {
  (window as any).ReactNativeWebView.postMessage = () => {
    throw new Error('bridge unavailable');
  };
  setPublicChatAuthSessionId('s1.browser-session');
  assert.equal(cookies.get('aglit_public_chat_session'), 's1.browser-session');
});

test('logout removes the public session cookie so it cannot override the next login', () => {
  setPublicChatAuthSessionId('s1.previous-session');
  clearPublicChatAuthSessionId();
  assert.equal(cookies.has('aglit_public_chat_session'), false);
});
