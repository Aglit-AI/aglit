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
        ios: ' https://app.aglit.dev/ ',
        shared: 'https://app.aglit.ai/',
        fallback: 'https://fallback.invalid/',
      }),
      'https://app.aglit.dev/'
    );
    assert.equal(
      resolveRemoteSurfaceHostOverride({
        platform: 'ios',
        shared: ' https://app.aglit.dev/ ',
        fallback: 'https://fallback.invalid/',
      }),
      'https://app.aglit.dev/'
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
        hostUrl: 'https://app.aglit.ai/',
      }),
      'https://app.aglit.ai/'
    );
  });

  it('loads the local hosted UI from a production-shaped Metro bundle', () => {
    assert.equal(
      preferDevClientLocalSurfaceHost({
        isDev: true,
        hostUrl: 'https://app.aglit.ai/',
      }),
      'https://app.aglit.dev'
    );
    assert.equal(
      preferDevClientLocalSurfaceHost({
        isDev: true,
        hostUrl: 'https://app.aglit.ai/',
        localSurfaceHostUrl: ' https://app.aglit.dev/ ',
      }),
      'https://app.aglit.dev'
    );
  });

  it('keeps the public HTTPS surface on physical iOS', () => {
    assert.equal(
      preferDevClientLocalSurfaceHost({
        isDev: true,
        hostUrl: 'https://app.aglit.ai/',
        keepPublicSurface: true,
      }),
      'https://app.aglit.ai'
    );
  });
});

describe('rewritePhysicalIosViteSurfaceHost', () => {
  it('rewrites hosted and local iOS surfaces onto a unicast USB Vite origin', () => {
    assert.equal(
      rewritePhysicalIosViteSurfaceHost({
        isDev: true,
        isIos: true,
        hostUrl: 'https://app.aglit.dev',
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
        hostUrl: 'https://app.aglit.ai',
        usbTunnelHost: '169.254.102.237',
      }),
      'https://app.aglit.ai'
    );
  });

  it('rewrites hosted iOS surfaces onto the USB developer-tunnel Vite port', () => {
    assert.equal(
      rewritePhysicalIosViteSurfaceHost({
        isDev: true,
        isIos: true,
        hostUrl: 'https://app.aglit.dev',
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
        hostUrl: 'https://app.aglit.dev',
      }),
      'https://app.aglit.dev'
    );
  });
});
