import { readGoogleBrowserProof } from './google-browser-navigation';

it('preserves actual browser view proof despite compact audit metadata', () => {
  const imageAssetUri = '/session-assets/aglit-milly-agent/smoke/browsers/tab/screenshots/view.png';
  const localScreenshotPath =
    '/Users/admin/Library/Application Support/Aglit AI/agents/aglit-milly-agent/sessions/smoke/browsers/tab/screenshots/view.png';
  const actualViewShape = {
    content: [
      { type: 'text', text: 'Captured the browser view.' },
      { type: 'resource_link', uri: imageAssetUri },
    ],
    isError: false,
    structuredContent: {
      action: 'view',
      success: true,
      result: { imageAssetUri, localScreenshotPath },
      imageAssetUri,
    },
    _meta: { action: 'view', imageAssetUri, sessionId: 'smoke' },
  };
  expect(readGoogleBrowserProof(actualViewShape)).toEqual({
    screenshotPath: imageAssetUri,
    sessionAssetUri: imageAssetUri,
  });
  expect(
    readGoogleBrowserProof({
      structuredContent: { action: 'view', success: true, result: { localScreenshotPath } },
    })
  ).toEqual({ screenshotPath: localScreenshotPath });
  expect(
    readGoogleBrowserProof({
      ...actualViewShape,
      structuredContent: { ...actualViewShape.structuredContent, success: false },
    })
  ).toEqual({});
});
