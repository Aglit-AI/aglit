import { shouldUseTinyLandscapeVisualStreamLayout } from './tinyLandscapeVisualStreamLayout';
import { shouldUseEmbeddedDesktopFullBleedLayout } from './embeddedDesktopStreamActivation';
import {
  getLatestVisualFramePath,
  getRenderableVisualFrames,
} from './webRtcLiveStreamPlayerFrames';
import { shouldShowWebRtcFallbackFrame } from './webRtcLiveStreamRenderState';
import { resolveLocalCursorCss, shouldRenderLocalCursorOverlay } from './localCursorOverlay';
import {
  resolveDesktopControlBannerPointerEventsClassName,
  resolveDesktopControlBannerTopClassName,
  shouldRequestDesktopControlForActivation,
} from './mobileStreamControlLayout';
import { resolveTinyLandscapeContentGeometry } from './streamViewportGeometry';
import {
  resolveContainedDesktopSurfaceSize,
  resolveContainedDesktopVideoGeometry,
  resolveStableDesktopSurfaceAspectRatio,
} from './webRtcDesktopSurfaceSizing';

describe('resolveDesktopControlBannerTopClassName', () => {
  it('keeps the ownership controls below the native mobile safe area', () => {
    expect(resolveDesktopControlBannerTopClassName(true)).toBe(
      'top-[max(3.75rem,calc(var(--aglit-native-safe-area-top,env(safe-area-inset-top,0px))+0.5rem))]'
    );
  });

  it('preserves the desktop banner position', () => {
    expect(resolveDesktopControlBannerTopClassName(false)).toBe('top-4');
  });
});

describe('resolveDesktopControlBannerPointerEventsClassName', () => {
  it('keeps the takeover banner hit-testable when Take control is available', () => {
    expect(resolveDesktopControlBannerPointerEventsClassName({ canTakeControl: true })).toBe(
      'pointer-events-auto'
    );
  });

  it('keeps informational ownership banners transparent to stream input', () => {
    expect(resolveDesktopControlBannerPointerEventsClassName({ canTakeControl: false })).toBe(
      'pointer-events-none'
    );
  });

  it('keeps the demo hiring CTA hit-testable', () => {
    expect(
      resolveDesktopControlBannerPointerEventsClassName({
        canTakeControl: false,
        hasActionCta: true,
      })
    ).toBe('pointer-events-auto');
  });
});

describe('shouldRequestDesktopControlForActivation', () => {
  it('requests control at touch capture before the remote input surface handles the gesture', () => {
    expect(shouldRequestDesktopControlForActivation({ phase: 'touch-start' })).toBe(true);
  });

  it.each(['touch', 'pen'])('requests control on %s pointer down', pointerType => {
    expect(shouldRequestDesktopControlForActivation({ phase: 'pointer-down', pointerType })).toBe(
      true
    );
    expect(shouldRequestDesktopControlForActivation({ phase: 'click', pointerType })).toBe(false);
  });

  it('keeps mouse and keyboard activation on click', () => {
    expect(
      shouldRequestDesktopControlForActivation({ phase: 'pointer-down', pointerType: 'mouse' })
    ).toBe(false);
    expect(shouldRequestDesktopControlForActivation({ phase: 'click', pointerType: 'mouse' })).toBe(
      true
    );
    expect(shouldRequestDesktopControlForActivation({ phase: 'click' })).toBe(true);
  });
});

describe('shouldUseTinyLandscapeVisualStreamLayout', () => {
  const portraitPhone = { width: 390, height: 844 };

  it.each(['app', 'browser'] as const)(
    'uses the landscape layout for full-screen %s streams on narrow portrait web viewports',
    streamType => {
      expect(
        shouldUseTinyLandscapeVisualStreamLayout({
          suppressInternalLandscapeRotation: false,
          mobileClient: false,
          isFullscreenLike: true,
          isPreview: false,
          streamType,
          viewportSize: portraitPhone,
        })
      ).toBe(true);
    }
  );

  it('rotates a fullscreen desktop stream to use a narrow portrait viewport', () => {
    expect(
      shouldUseTinyLandscapeVisualStreamLayout({
        suppressInternalLandscapeRotation: false,
        mobileClient: false,
        isFullscreenLike: true,
        isPreview: false,
        streamType: 'desktop',
        viewportSize: portraitPhone,
      })
    ).toBe(true);
  });

  it.each(['desktop', 'app', 'browser'] as const)(
    'does not rotate non-expanded %s streams on narrow portrait viewports',
    streamType => {
      expect(
        shouldUseTinyLandscapeVisualStreamLayout({
          suppressInternalLandscapeRotation: false,
          mobileClient: false,
          isFullscreenLike: false,
          isPreview: false,
          streamType,
          viewportSize: portraitPhone,
        })
      ).toBe(false);
    }
  );

  it('does not rotate previews', () => {
    expect(
      shouldUseTinyLandscapeVisualStreamLayout({
        suppressInternalLandscapeRotation: false,
        mobileClient: false,
        isFullscreenLike: true,
        isPreview: true,
        streamType: 'app',
        viewportSize: portraitPhone,
      })
    ).toBe(false);
  });

  it('rotates expanded desktop streams inside the mobile WebView', () => {
    expect(
      shouldUseTinyLandscapeVisualStreamLayout({
        suppressInternalLandscapeRotation: false,
        mobileClient: true,
        isFullscreenLike: true,
        isPreview: false,
        streamType: 'desktop',
        viewportSize: portraitPhone,
      })
    ).toBe(true);
  });
});

describe('resolveTinyLandscapeContentGeometry', () => {
  it('fills the portrait viewport after reserving only the fixed action rail', () => {
    expect(resolveTinyLandscapeContentGeometry({ width: 393, height: 852 }, 92)).toEqual({
      width: 852,
      height: 301,
      left: 150.5,
      top: 426,
    });
  });

  it('uses the full viewport when no action rail is present', () => {
    expect(resolveTinyLandscapeContentGeometry({ width: 393, height: 852 }, 0)).toEqual({
      width: 852,
      height: 393,
      left: 196.5,
      top: 426,
    });
  });
});

describe('shouldUseEmbeddedDesktopFullBleedLayout', () => {
  it('uses the full-bleed embedded layout for desktop streams in compact viewports', () => {
    expect(
      shouldUseEmbeddedDesktopFullBleedLayout({
        hasParentFullscreenToggle: true,
        isFullscreenLike: false,
        isPreview: false,
        streamType: 'desktop',
        viewportSize: { width: 800, height: 513 },
      })
    ).toBe(true);
  });

  it('does not use the embedded full-bleed layout once the stream is already fullscreen', () => {
    expect(
      shouldUseEmbeddedDesktopFullBleedLayout({
        hasParentFullscreenToggle: true,
        isFullscreenLike: true,
        isPreview: false,
        streamType: 'desktop',
        viewportSize: { width: 390, height: 844 },
      })
    ).toBe(false);
  });

  it('does not change normal large desktop control surfaces', () => {
    expect(
      shouldUseEmbeddedDesktopFullBleedLayout({
        hasParentFullscreenToggle: false,
        isFullscreenLike: false,
        isPreview: false,
        streamType: 'desktop',
        viewportSize: { width: 1280, height: 900 },
      })
    ).toBe(false);
  });
});

describe('resolveStableDesktopSurfaceAspectRatio', () => {
  it('rejects implausibly hyper-wide desktop metadata that would desync input mapping', () => {
    expect(
      resolveStableDesktopSurfaceAspectRatio('3440 / 900', { width: 3440, height: 900 })
    ).toBeUndefined();
  });

  it('preserves normal desktop stream aspect ratios', () => {
    expect(
      resolveStableDesktopSurfaceAspectRatio('1920 / 1080', { width: 1920, height: 1080 })
    ).toBe('1920 / 1080');
  });

  it('preserves common ultrawide desktop stream aspect ratios', () => {
    expect(
      resolveStableDesktopSurfaceAspectRatio('3440 / 1440', { width: 3440, height: 1440 })
    ).toBe('3440 / 1440');
  });
});

describe('resolveContainedDesktopSurfaceSize', () => {
  it('preserves desktop aspect ratio when chat layout height is the limiting dimension', () => {
    expect(resolveContainedDesktopSurfaceSize('1440 / 900', { width: 1384, height: 506 })).toEqual({
      width: 810,
      height: 506,
    });
  });

  it('preserves desktop aspect ratio when viewport width is the limiting dimension', () => {
    expect(resolveContainedDesktopSurfaceSize('1440 / 900', { width: 800, height: 800 })).toEqual({
      width: 800,
      height: 500,
    });
  });
});

describe('resolveContainedDesktopVideoGeometry', () => {
  it('maximizes a landscape desktop frame in a narrow inline viewport without cropping', () => {
    expect(
      resolveContainedDesktopVideoGeometry(
        { width: 1600, height: 1000 },
        { width: 390, height: 622 }
      )
    ).toEqual({
      intrinsicSize: { width: 1600, height: 1000 },
      renderedBox: { left: 0, top: 189, width: 390, height: 244 },
    });
  });

  it('normalizes quarter-turned intrinsic video dimensions before containment', () => {
    expect(
      resolveContainedDesktopVideoGeometry(
        { width: 1000, height: 1600 },
        { width: 390, height: 622 },
        90
      )
    ).toEqual({
      intrinsicSize: { width: 1600, height: 1000 },
      renderedBox: { left: 0, top: 189, width: 390, height: 244 },
    });
  });

  it('reserves the fixed rail and maximizes fullscreen landscape video', () => {
    expect(
      resolveContainedDesktopVideoGeometry(
        { width: 1600, height: 1000 },
        { width: 760, height: 393 }
      )
    ).toEqual({
      intrinsicSize: { width: 1600, height: 1000 },
      renderedBox: { left: 65.5, top: 0, width: 629, height: 393 },
    });
  });
});

describe('getLatestVisualFramePath', () => {
  it('uses the newest visual frame path when explicit last-frame state is missing', () => {
    expect(
      getLatestVisualFramePath([
        { type: 'visual', path: 'frame-old.webp', timestamp: 1 },
        { type: 'visual', path: '', timestamp: 2 },
        { type: 'visual', path: 'frame-new.webp', timestamp: 3 },
      ])
    ).toBe('frame-new.webp');
  });

  it('uses a session asset URI when a visual frame has no path', () => {
    expect(
      getLatestVisualFramePath([
        { type: 'visual', path: '', timestamp: 1 },
        {
          type: 'visual',
          path: '',
          sessionAssetUri: 'aglit-session-asset://frames/frame-new.webp',
          timestamp: 2,
        } as any,
      ])
    ).toBe('aglit-session-asset://frames/frame-new.webp');
  });

  it('returns null when no frame has a usable path', () => {
    expect(
      getLatestVisualFramePath([
        { type: 'visual', path: '', timestamp: 1 },
        { type: 'visual', path: '   ', timestamp: 2 },
      ])
    ).toBeNull();
  });
});

describe('getRenderableVisualFrames', () => {
  it('keeps agent-scoped session asset frames when the legacy path field is empty', () => {
    const sessionAssetUri =
      '/session-assets/aglit-agle-agent/session-1/browsers/123/live-stream/frame.png';
    const frames = getRenderableVisualFrames([
      {
        type: 'visual',
        path: '',
        sessionAssetUri,
        timestamp: 1,
      } as any,
    ]);

    expect(frames).toHaveLength(1);
    expect(getLatestVisualFramePath(frames)).toBe(sessionAssetUri);
  });
});

describe('shouldShowWebRtcFallbackFrame', () => {
  it('never shows a stale snapshot as the live preview', () => {
    expect(
      shouldShowWebRtcFallbackFrame({
        latestFramePath: 'frame-latest.webp',
        hasConnectedRemoteVideoTrack: true,
        hasRenderableVideo: false,
      })
    ).toBe(false);
    expect(
      shouldShowWebRtcFallbackFrame({
        latestFramePath: 'frame-latest.webp',
        hasConnectedRemoteVideoTrack: false,
        hasRenderableVideo: false,
      })
    ).toBe(false);
  });

  it('hides the fallback once decoded WebRTC video is renderable', () => {
    expect(
      shouldShowWebRtcFallbackFrame({
        latestFramePath: 'frame-latest.webp',
        hasConnectedRemoteVideoTrack: true,
        hasRenderableVideo: true,
      })
    ).toBe(false);
  });
});

describe('shouldRenderLocalCursorOverlay', () => {
  const baseCursor = {
    visible: true,
    x: 20,
    y: 24,
    pressed: false,
    pulseKey: 0,
    cursorShape: 'default' as const,
    source: 'mouse' as const,
  };

  it('does not render host cursors in the local overlay', () => {
    expect(shouldRenderLocalCursorOverlay({ ...baseCursor, source: 'host' }, true)).toBe(false);
  });

  it('suppresses passive text cursors over desktop streams', () => {
    expect(shouldRenderLocalCursorOverlay({ ...baseCursor, cursorShape: 'text' }, true)).toBe(
      false
    );
  });

  it('keeps an active pressed text cursor visible during direct interaction', () => {
    expect(
      shouldRenderLocalCursorOverlay({ ...baseCursor, cursorShape: 'text', pressed: true }, true)
    ).toBe(true);
  });
  it('keeps passive text and host cursor state from becoming a native I-beam', () => {
    expect(resolveLocalCursorCss({ ...baseCursor, cursorShape: 'text' }, true)).toBe('default');
    expect(
      resolveLocalCursorCss({ ...baseCursor, cursorShape: 'text', source: 'host' }, true)
    ).toBe('default');
  });
  it('uses one synthetic cursor while direct input is active', () => {
    expect(resolveLocalCursorCss(baseCursor, true)).toBe('none');
    expect(resolveLocalCursorCss({ ...baseCursor, cursorShape: 'text', pressed: true }, true)).toBe(
      'none'
    );
  });
});
