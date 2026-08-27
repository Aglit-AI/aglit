import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';

import { describe, expect, it, jest } from '@jest/globals';

import { MobileDeviceRequest, MobileDeviceResponse } from './MobileDevicePreviews';

jest.mock('@/components/shared/SecureMedia', () => ({
  resolveSessionAssetSrc: (paths: string[]) =>
    paths[0] ? `/session-assets/root-agent/session/${paths[0].split('/').pop()}` : null,
  SecureImage: ({ src, alt }: { src: string; alt: string }) => <img src={src} alt={alt} />,
}));

const renderPreview = (element: ReactElement) => renderToStaticMarkup(element);

describe('mobile device previews', () => {
  it('shows the iPhone action, reason, target app, and coordinates', () => {
    const markup = renderPreview(
      <MobileDeviceRequest
        platform="ios"
        args={{
          action: 'tap',
          bundleId: 'ai.aglit.mobile',
          x: 120,
          y: 480,
          x_aglit_ai_tool_reason: 'Open account settings',
        }}
      />
    );
    expect(markup).toContain('iPhone · Tap screen');
    expect(markup).toContain('Open account settings');
    expect(markup).toContain('ai.aglit.mobile');
    expect(markup).toContain('120, 480');
  });

  it('shows Android launch details without exposing a passcode', () => {
    const markup = renderPreview(
      <MobileDeviceRequest
        platform="android"
        args={{
          action: 'launch',
          packageName: 'ai.aglit.mobile',
          activity: '.MainActivity',
          passcode: '123456',
        }}
      />
    );
    expect(markup).toContain('Android · Launch app');
    expect(markup).toContain('ai.aglit.mobile');
    expect(markup).not.toContain('123456');
  });

  it('renders an iPhone screenshot proof from the structured result', () => {
    const markup = renderPreview(
      <MobileDeviceResponse
        platform="ios"
        args={{ action: 'screenshot' }}
        result={{ success: true, outputPath: '/tmp/iphone-proof.png' }}
      />
    );
    expect(markup).toContain('iPhone · Capture screen complete');
    expect(markup).toContain('alt="iPhone · Capture screen complete"');
    expect(markup).toContain('iphone-proof.png');
  });

  it('offers a control dialog for a successful iPhone stream', () => {
    const markup = renderPreview(
      <MobileDeviceResponse
        platform="ios"
        args={{ action: 'stream' }}
        result={{
          success: true,
          streamUrl: 'http://iphone-bridge/stream.mjpeg',
          controlUrl: 'http://iphone-bridge/control',
        }}
      />
    );
    expect(markup).toContain('Open iPhone controls');
    expect(markup).toContain('aria-label="Open iPhone controls"');
    expect(markup).toContain('src="http://iphone-bridge/stream.mjpeg"');
    expect(markup).not.toContain('http://iphone-bridge/control');
  });

  it('renders Android failures with the returned error', () => {
    const markup = renderPreview(
      <MobileDeviceResponse
        platform="android"
        args={{ action: 'install' }}
        result={{ success: false, error: 'No connected device' }}
      />
    );
    expect(markup).toContain('Android · Install app failed');
    expect(markup).toContain('No connected device');
  });
});
