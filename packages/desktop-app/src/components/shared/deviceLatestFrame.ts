export const isDeviceLatestFrameRequest = (targetUrl: string): boolean =>
  /\/session-assets\/(?:sessions|root-agent)\/device-latest-frame\/desktop\/latest\.png(?:[?#]|$)/.test(
    targetUrl
  );