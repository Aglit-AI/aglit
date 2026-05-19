import assert from 'node:assert/strict';

import {
  captureMeridianProofWithDesktopFallback,
  describeMeridianProofSource,
  type MeridianProofFrame,
} from '../src/tools/app-tools/tools/custom_meridian_app/proof.ts';

const hasFrameRef = (frame: MeridianProofFrame): boolean =>
  Boolean(frame.localPath || frame.sessionAssetUri);

async function main(): Promise<void> {
  const desktopFallback = await captureMeridianProofWithDesktopFallback({
    session: { id: 'session-desktop' },
    input: { action: 'ask_meridian' },
    hasBrowserSession: true,
    reason: 'Regression: desktop fallback when browser proof is unavailable',
    captureBrowserProof: async () => ({
      frame: {},
      screenshotSize: undefined,
      source: 'none',
    }),
    captureDesktopView: async () => ({
      screenshotPath: '/tmp/meridian-proof-fallback.png',
      screenshotSessionAssetUri: 'session://meridian-proof-fallback',
    }),
    mapDesktopViewToFrame: desktopView => ({
      localPath: desktopView.screenshotPath,
      sessionAssetUri: desktopView.screenshotSessionAssetUri,
    }),
    hasFrameRef,
  });

  assert.equal(desktopFallback.source, 'desktop_view');
  assert.equal(desktopFallback.frame.localPath, '/tmp/meridian-proof-fallback.png');
  assert.equal(
    describeMeridianProofSource(
      desktopFallback,
      {
        browserAvailableText: 'Included the browser screenshot.',
        desktopAvailableText: 'Included the desktop screenshot fallback.',
        missingText: 'No screenshot was available.',
      },
      hasFrameRef
    ),
    'Included the desktop screenshot fallback.'
  );

  const browserProof = await captureMeridianProofWithDesktopFallback({
    session: { id: 'session-browser' },
    input: { action: 'ask_meridian' },
    hasBrowserSession: true,
    reason: 'Regression: preserve browser proof when present',
    captureBrowserProof: async () => ({
      frame: {
        localPath: '/tmp/meridian-browser-proof.png',
        sessionAssetUri: 'session://meridian-browser-proof',
      },
      screenshotSize: { width: 1280, height: 720 },
      source: 'browser_view',
    }),
    captureDesktopView: async () => {
      throw new Error('Desktop fallback should not run when browser proof exists.');
    },
    mapDesktopViewToFrame: () => null,
    hasFrameRef,
  });

  assert.equal(browserProof.source, 'browser_view');
  assert.equal(browserProof.frame.localPath, '/tmp/meridian-browser-proof.png');
  assert.equal(
    describeMeridianProofSource(
      browserProof,
      {
        browserAvailableText: 'Included the browser screenshot.',
        desktopAvailableText: 'Included the desktop screenshot fallback.',
        missingText: 'No screenshot was available.',
      },
      hasFrameRef
    ),
    'Included the browser screenshot.'
  );

  const missingProof = await captureMeridianProofWithDesktopFallback({
    session: { id: 'session-none' },
    input: { action: 'ask_meridian' },
    hasBrowserSession: false,
    reason: 'Regression: preserve missing-proof state when no proof exists',
    captureBrowserProof: async () => {
      throw new Error('Browser proof should not run without a browser session.');
    },
    captureDesktopView: async () => null,
    mapDesktopViewToFrame: () => null,
    hasFrameRef,
  });

  assert.equal(missingProof.source, 'none');
  assert.equal(
    describeMeridianProofSource(
      missingProof,
      {
        browserAvailableText: 'Included the browser screenshot.',
        desktopAvailableText: 'Included the desktop screenshot fallback.',
        missingText: 'No screenshot was available.',
      },
      hasFrameRef
    ),
    'No screenshot was available.'
  );

  console.log('meridian-proof-fallback: ok');
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
