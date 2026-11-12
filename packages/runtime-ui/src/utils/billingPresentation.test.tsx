import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';
import { supportsBillingPresentation } from './billingPresentation';
import { SharedSubscriptionSettings } from '../components/settings/SharedSubscriptionSettings';

jest.mock('./externalLinks', () => ({ openExternalUrl: () => false }));

const client = {} as Parameters<typeof SharedSubscriptionSettings>[0]['client'];
const container = window as unknown as {
  ReactNativeWebView?: unknown;
  __AGLIT_MOBILE_CLIENT__?: boolean;
  electronAPI?: { customerHost?: unknown; invoke?: unknown };
};
afterEach(() => {
  delete container.ReactNativeWebView;
  delete container.__AGLIT_MOBILE_CLIENT__;
  delete container.electronAPI;
});

it.each([
  ['web', {}, true],
  ['desktop', { electronAPI: { invoke: () => {} } }, true],
  ['mobile bridge', { ReactNativeWebView: { postMessage: () => {} } }, false],
  ['mobile startup marker', { __AGLIT_MOBILE_CLIENT__: true }, false],
  ['Host before guest setup', { electronAPI: { customerHost: {} } }, false],
] as const)('%s exposes billing only on supported surfaces', (_name, context, expected) => {
  Object.assign(container, context);
  expect(supportsBillingPresentation()).toBe(expected);
  const html = renderToStaticMarkup(<SharedSubscriptionSettings client={client} userId="test-account" />);
  if (expected) expect(html).toContain('Upgrade');
  else expect(html).toBe('');
});
