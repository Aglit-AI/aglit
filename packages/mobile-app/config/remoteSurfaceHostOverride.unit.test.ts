import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  preferDevClientLocalSurfaceHost,
  resolveMetroUsbViteOrigin,
  resolveRemoteSurfaceHostOverride,
  rewritePhysicalIosViteSurfaceHost,
} from './remoteSurfaceHostOverride.ts';

describe('resolveRemoteSurfaceHostOverride', () => {
  it('uses statically readable iOS and shared Expo overrides before the dynamic fallback', () => {
    assert.equal(
      resolveRemoteSurfaceHostOverride({
        platform: 'ios',
        ios: ' https://console.aglit.app/ ',
        shared: 'https://console.aglit.ai/',
        fallback: 'https://fallback.invalid/',
      }),
      'https://console.aglit.app/'
    );
    assert.equal(
      resolveRemoteSurfaceHostOverride({
        platform: 'ios',
        shared: ' https://console.aglit.app/ ',
        fallback: 'https://fallback.invalid/',
      }),
      'https://console.aglit.app/'
    );
  });

  it('does not use the other platform override', () => {
    assert.equal(
      resolveRemoteSurfaceHostOverride({
        platform: 'ios',
        android: 'https://android.invalid/',
        fallback: 'https://fallback.invalid/',
      }),
      'https://fallback.invalid/'
    );
  });
});

describe('preferDevClientLocalSurfaceHost', () => {
  it('keeps production hosts outside the Metro dev client', () => {
    assert.equal(
      preferDevClientLocalSurfaceHost({
        isDev: false,
        hostUrl: 'https://console.aglit.ai/',
      }),
      'https://console.aglit.ai/'
    );
  });

  it('loads the local hosted UI from a production-shaped Metro bundle', () => {
    assert.equal(
      preferDevClientLocalSurfaceHost({
        isDev: true,
        hostUrl: 'https://console.aglit.ai/',
      }),
      'https://console.aglit.app'
    );
    assert.equal(
      preferDevClientLocalSurfaceHost({
        isDev: true,
        hostUrl: 'https://console.aglit.ai/',
        localSurfaceHostUrl: ' https://console.aglit.app/ ',
      }),
      'https://console.aglit.app'
    );
  });

  it('preserves the configured local HTTPS surface', () => {
    assert.equal(
      preferDevClientLocalSurfaceHost({
        isDev: true,
        hostUrl: 'https://console.aglit.app',
      }),
      'https://console.aglit.app'
    );
  });
});

describe('rewritePhysicalIosViteSurfaceHost', () => {
  it('rewrites hosted and local iOS surfaces onto a unicast USB Vite origin', () => {
    assert.equal(
      rewritePhysicalIosViteSurfaceHost({
        isDev: true,
        isIos: true,
        hostUrl: 'https://console.aglit.app',
        usbTunnelHost: '192.168.1.20',
      }),
      'http://192.168.1.20:6173'
    );
    assert.equal(
      rewritePhysicalIosViteSurfaceHost({
        isDev: true,
        isIos: true,
        hostUrl: 'http://allens-macbook-pro.local:5174/',
        usbTunnelHost: '192.168.1.20',
      }),
      'http://192.168.1.20:6173'
    );
  });

  it('does not point WKWebView at USB NCM link-local addresses', () => {
    assert.equal(
      rewritePhysicalIosViteSurfaceHost({
        isDev: true,
        isIos: true,
        hostUrl: 'https://console.aglit.ai',
        usbTunnelHost: '169.254.102.237',
      }),
      'https://console.aglit.ai'
    );
  });

  it('rewrites hosted iOS surfaces onto the USB developer-tunnel Vite port', () => {
    assert.equal(
      rewritePhysicalIosViteSurfaceHost({
        isDev: true,
        isIos: true,
        hostUrl: 'https://console.aglit.app',
        usbTunnelHost: 'fd81:ab67:d21b::2',
      }),
      'http://[fd81:ab67:d21b::2]:16173'
    );
    assert.equal(
      resolveMetroUsbViteOrigin(
        'http://[fd81:ab67:d21b::2]:18081/index.bundle?platform=ios&dev=true'
      ),
      'http://[fd81:ab67:d21b::2]:16173'
    );
  });

  it('leaves hosted surfaces unchanged without a USB tunnel host', () => {
    assert.equal(
      rewritePhysicalIosViteSurfaceHost({
        isDev: true,
        isIos: true,
        hostUrl: 'https://console.aglit.app',
      }),
      'https://console.aglit.app'
    );
  });
});
