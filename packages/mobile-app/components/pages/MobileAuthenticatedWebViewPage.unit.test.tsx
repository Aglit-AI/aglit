/** @jest-environment jsdom */
import React from 'react';

import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react';

import { MobileAuthenticatedWebViewPage } from './MobileAuthenticatedWebViewPage';

const mockAppStateListeners = new Set<(state: string) => void>();
const changeAppState = (state: string) =>
  act(() => {
    for (const listener of mockAppStateListeners) listener(state);
  });

jest.mock(
  'react-native',
  () => {
    const React = require('react');
    const view = ({ children, pointerEvents }: any) =>
      React.createElement('div', { 'data-pointer-events': pointerEvents }, children);
    return {
      View: view,
      KeyboardAvoidingView: view,
      Text: ({ children, accessibilityRole }: any) =>
        React.createElement(
          'span',
          { role: accessibilityRole === 'alert' ? 'alert' : undefined },
          children
        ),
      Pressable: ({ children, onPress }: any) =>
        React.createElement('button', { onClick: onPress }, children),
      ActivityIndicator: () => React.createElement('span', null, 'Loading'),
      AppState: {
        currentState: 'active',
        addEventListener: (_: string, listener: (state: string) => void) => {
          mockAppStateListeners.add(listener);
          return { remove: () => mockAppStateListeners.delete(listener) };
        },
      },
      Keyboard: { isVisible: () => false },
      Platform: { OS: 'ios' },
      NativeModules: {},
      Linking: { openURL: jest.fn() },
    };
  },
  { virtual: true }
);

jest.mock(
  'react-native-webview',
  () => ({
    __esModule: true,
    default: require('react').forwardRef(
      ({ onMessage, onLoadStart, onLoadEnd, onError, onHttpError }: any, _ref: unknown) =>
        require('react').createElement(
          'div',
          {
            'data-testid': 'loaded-webview',
            onClick: (event: any) => {
              if (event.target !== event.currentTarget) return;
              onMessage({
                nativeEvent: {
                  data: JSON.stringify({
                    type: 'webViewDocumentState',
                    hasEmployeeSelector: true,
                    hasMainDebug: false,
                  }),
                },
              });
            },
          },
          require('react').createElement(
            'button',
            {
              onClick: () =>
                onError({
                  nativeEvent: {
                    code: -1009,
                    url: 'https://console.aglit.ai/employees/employee/chats',
                  },
                }),
            },
            'Network failure'
          ),
          require('react').createElement(
            'button',
            {
              onClick: () =>
                onHttpError({
                  nativeEvent: {
                    statusCode: 403,
                    url: 'https://console.aglit.ai/employees/employee/chats',
                  },
                }),
            },
            'Document denied'
          ),
          require('react').createElement(
            'button',
            {
              onClick: () =>
                onLoadStart({
                  nativeEvent: { url: 'https://console.aglit.ai/employees/employee/chats' },
                }),
            },
            'Document start'
          ),
          require('react').createElement(
            'button',
            {
              onClick: () =>
                onLoadEnd({
                  nativeEvent: { url: 'https://console.aglit.ai/employees/employee/chats' },
                }),
            },
            'Navigation finish'
          )
        )
    ),
  }),
  { virtual: true }
);

beforeEach(() => {
  (globalThis as any).__DEV__ = false;
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

const props = () => ({
  styles: {
    mobileWebShellLoading: {},
    mobileWebShellLoadingOverlay: {},
    mobileWebShellLoadingText: {},
    mobileWebShellWebView: {},
  },
  source: { uri: 'https://console.aglit.ai/employees/employee/chats' },
  ready: false,
  webViewRef: { current: null },
  bridgeScript: '',
  reloadKey: 0,
  loadingLabel: 'Opening chat',
  onRetry: jest.fn(),
  onReturnToSignIn: jest.fn(),
  onMessage: jest.fn(),
});

it('offers interactive normal sign-in recovery while a loaded page cannot become chat-ready', () => {
  const input = props();
  const view = render(<MobileAuthenticatedWebViewPage {...input} />);
  expect(screen.getByText('Opening chat')).toBeTruthy();
  expect(screen.getByTestId('loaded-webview')).toBeTruthy();
  const recovery = screen.getByRole('button', { name: 'Return to sign in' });
  expect(recovery.closest('[data-pointer-events]')?.getAttribute('data-pointer-events')).toBe(
    'auto'
  );
  fireEvent.click(recovery);
  expect(input.onReturnToSignIn).toHaveBeenCalledTimes(1);
  expect(input.onRetry).not.toHaveBeenCalled();
  expect(input.onMessage).not.toHaveBeenCalled();
  view.rerender(<MobileAuthenticatedWebViewPage {...input} ready />);
  expect(screen.queryByRole('button', { name: 'Return to sign in' })).toBeNull();
});

it('keeps retry and sign-in recovery available for an explicit bootstrap failure', () => {
  const input = props();
  render(<MobileAuthenticatedWebViewPage {...input} loadingError="Workspace access denied" />);
  expect(screen.getByRole('alert').textContent).toBe('Workspace access denied');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  fireEvent.click(screen.getByRole('button', { name: 'Return to sign in' }));
  expect(input.onRetry).toHaveBeenCalledTimes(1);
  expect(input.onReturnToSignIn).toHaveBeenCalledTimes(1);
});

it('reveals employee selection before chat readiness and resets it for a new document', () => {
  const input = props();
  const view = render(<MobileAuthenticatedWebViewPage {...input} />);
  fireEvent.click(screen.getByTestId('loaded-webview'));
  expect(screen.queryByText('Opening chat')).toBeNull();
  expect(input.onMessage).toHaveBeenCalledTimes(1);
  expect(input.onRetry).not.toHaveBeenCalled();
  act(() => jest.advanceTimersByTime(60_000));
  expect(screen.queryByRole('alert')).toBeNull();
  view.rerender(<MobileAuthenticatedWebViewPage {...input} reloadKey={1} />);
  expect(screen.getByText('Opening chat')).toBeTruthy();
});

it('does not reinject for history notifications emitted by bridge route restoration', () => {
  const input = props();
  const injectJavaScript = jest.fn(() => {
    // iOS reports history.replaceState as another navigation finish. The bridge
    // restores history synchronously, so reinjection must be consumed first.
    if (injectJavaScript.mock.calls.length < 8) {
      fireEvent.click(screen.getByRole('button', { name: 'Navigation finish' }));
    }
  });
  const webViewRef = { current: { injectJavaScript } } as any;
  render(<MobileAuthenticatedWebViewPage {...input} webViewRef={webViewRef} />);
  injectJavaScript.mockClear();
  fireEvent.click(screen.getByRole('button', { name: 'Document start' }));
  fireEvent.click(screen.getByRole('button', { name: 'Navigation finish' }));
  expect(injectJavaScript).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Navigation finish' }));
  expect(injectJavaScript).toHaveBeenCalledTimes(1);
  // A real redirect/new document still receives bridge installation.
  fireEvent.click(screen.getByRole('button', { name: 'Document start' }));
  fireEvent.click(screen.getByRole('button', { name: 'Navigation finish' }));
  expect(injectJavaScript).toHaveBeenCalledTimes(2);
});

it('retries an unready failed document once on a real foreground instead of leaving its error overlay', () => {
  const input = props();
  render(<MobileAuthenticatedWebViewPage {...input} />);
  fireEvent.click(screen.getByRole('button', { name: 'Network failure' }));
  expect(screen.getByRole('alert').textContent).toContain('Unable to open Aglit');
  changeAppState('background');
  changeAppState('active');
  changeAppState('active');
  expect(input.onRetry).toHaveBeenCalledTimes(1);
});

it('clears a stale native error when the current document reports its live employee selector', () => {
  const input = props();
  render(<MobileAuthenticatedWebViewPage {...input} />);
  fireEvent.click(screen.getByRole('button', { name: 'Network failure' }));
  expect(screen.getByRole('alert')).toBeTruthy();
  fireEvent.click(screen.getByTestId('loaded-webview'));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(input.onRetry).not.toHaveBeenCalled();
});

it('does not retry a denied document around authorization on foreground', () => {
  const input = props();
  render(<MobileAuthenticatedWebViewPage {...input} />);
  fireEvent.click(screen.getByRole('button', { name: 'Document denied' }));
  act(() => jest.advanceTimersByTime(60_000));
  changeAppState('background');
  changeAppState('active');
  act(() => jest.advanceTimersByTime(3_000));
  expect(input.onRetry).not.toHaveBeenCalled();
});
