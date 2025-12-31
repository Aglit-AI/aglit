/// <reference types="jest" />
/**
 * click-annotation.test.ts
 *
 * Unit tests for click annotation utilities.
 */

import {
  buildClickResourceMeta,
  ClickPhase,
  createClickAnnotationMetadata,
} from './click-annotation';

describe('click annotation utilities', () => {
  describe('createClickAnnotationMetadata', () => {
    it('returns normalized bounding box for valid input', () => {
      const metadata = createClickAnnotationMetadata({
        frameWidth: 800,
        frameHeight: 600,
        pointX: 400,
        pointY: 300,
        radiusPx: 50,
        label: 'Target',
        text: 'Tap here',
      });

      expect(metadata).toBeTruthy();
      expect(metadata?.normalizedBoundingBox.topLeft?.x).toBeCloseTo(0.4375);
      expect(metadata?.normalizedBoundingBox.topLeft?.y).toBeCloseTo(0.4166666667);
      expect(metadata?.normalizedBoundingBox.bottomRight?.x).toBeCloseTo(0.5625);
      expect(metadata?.normalizedBoundingBox.bottomRight?.y).toBeCloseTo(0.5833333333);
      expect(metadata?.label).toBe('Target');
      expect(metadata?.text).toBe('Tap here');
    });

    it('returns null when frame dimensions are invalid', () => {
      expect(
        createClickAnnotationMetadata({
          frameWidth: 0,
          frameHeight: 100,
          pointX: 10,
          pointY: 10,
        })
      ).toBeNull();
    });
  });

  describe('buildClickResourceMeta', () => {
    it('includes annotation metadata and core click details', () => {
      const meta = buildClickResourceMeta({
        uri: '/session-assets/foo/bar/screenshot.png',
        sessionAssetUri: '/session-assets/foo/bar/screenshot.png',
        screenshotPath: '/session-assets/foo/bar/screenshot.png',
        clickPhase: 'before' as ClickPhase,
        coordinateSystem: 'window',
        screenCoordinates: { x: 100, y: 200 },
        windowCoordinates: { x: 50, y: 75 },
        windowBounds: { x: 25, y: 25, width: 500, height: 400 },
        appId: 'com.example.app',
        windowId: 42,
        annotationInput: {
          frameWidth: 500,
          frameHeight: 400,
          pointX: 50,
          pointY: 75,
        },
        annotationLabel: 'Click',
        annotationText: 'Click at (50, 75)',
      });

      expect(meta['x-type-subtype']).toBe('image');
      expect(meta.sessionAssetUri).toBe('/session-assets/foo/bar/screenshot.png');
      expect(meta.clickPhase).toBe('before');
      expect(meta.appId).toBe('com.example.app');
      expect(meta.windowId).toBe(42);
      expect(meta.annotation).toBeDefined();
      expect((meta.annotation as any).label).toBe('Click');
    });
  });
});
