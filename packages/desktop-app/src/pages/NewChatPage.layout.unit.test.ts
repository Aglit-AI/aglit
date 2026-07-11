import fs from 'node:fs';
import path from 'node:path';

const indexCss = fs.readFileSync(path.resolve(__dirname, '../index.css'), 'utf8');
const webRtcPlayerSource = fs.readFileSync(
  path.resolve(__dirname, '../components/chat/live-stream/WebRTCLiveStreamPlayer.tsx'),
  'utf8'
);
const newChatPageSource = fs.readFileSync(path.resolve(__dirname, './NewChatPage.tsx'), 'utf8');

const readBlock = (source: string, marker: string, useLastMatch = false): string => {
  const markerIndex = useLastMatch ? source.lastIndexOf(marker) : source.indexOf(marker);
  expect(markerIndex).toBeGreaterThanOrEqual(0);
  const bodyStart = source.indexOf('{', markerIndex);
  expect(bodyStart).toBeGreaterThan(markerIndex);

  let depth = 0;
  for (let index = bodyStart; index < source.length; index += 1) {
    if (source[index] === '{') {
      depth += 1;
    } else if (source[index] === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(bodyStart + 1, index);
      }
    }
  }

  throw new Error(`Unclosed CSS block for ${marker}`);
};

const readRule = (selector: string): string => readBlock(indexCss, selector);
const readLastRule = (selector: string): string => readBlock(indexCss, selector, true);

const narrowLayoutCss = readBlock(indexCss, '@media (max-width: 720px), (max-height: 560px)');

describe('NewChatPage stream and composer layout', () => {
  it('keeps equal horizontal and bottom padding on both new-chat shells', () => {
    const shellMatches =
      newChatPageSource.match(
        /aglit-new-chat-main-shell[^\n]+px-5 pb-5 pt-4 sm:px-7 sm:pb-7/g
      ) ?? [];
    expect(shellMatches).toHaveLength(2);
    expect(newChatPageSource).not.toMatch(/aglit-new-chat-main-shell[^\n]+(?:pl-|pr-)/);
  });

  it('keeps the desktop stream full height behind the composer', () => {
    const stageRule = readRule('.aglit-new-chat-stream-stage {');
    const composerRule = readRule('.aglit-new-chat-composer-dock {');

    expect(stageRule).toContain('position: absolute');
    expect(stageRule).toContain('inset: 0');
    expect(stageRule).toContain('z-index: 0');
    expect(stageRule).not.toContain('height:');
    expect(stageRule).not.toContain('aspect-ratio:');
    expect(composerRule).toContain('position: absolute');
    expect(composerRule).toContain('inset-inline: 0');
    expect(composerRule).toContain('z-index: 20');
    expect(composerRule).toContain('bottom: max(0.5rem, env(safe-area-inset-bottom))');
    expect(indexCss).not.toContain('--aglit-new-chat-composer-height');
    expect(newChatPageSource).not.toContain('setComposerDockElement');
    expect(newChatPageSource).not.toContain('ResizeObserver');
  });

  it('overlays the composer on the tall stream at narrow and mobile sizes', () => {
    const frameRule = readBlock(
      narrowLayoutCss,
      '.aglit-new-chat-desktop-frame.has-mobile-stream:not(.is-mobile-stream-expanded) {'
    );
    const stageRule = readBlock(
      narrowLayoutCss,
      '.aglit-new-chat-desktop-frame.has-mobile-stream:not(.is-mobile-stream-expanded)\n    .aglit-new-chat-stream-stage,'
    );
    const composerRule = readBlock(narrowLayoutCss, '.aglit-new-chat-composer-dock {');

    expect(frameRule).toContain('position: relative');
    expect(frameRule).toContain('display: block');
    expect(stageRule).toContain('position: absolute');
    expect(stageRule).toContain('inset: 0');
    expect(stageRule).toContain('z-index: 0');
    expect(stageRule).not.toContain('height:');
    expect(stageRule).not.toContain('aspect-ratio:');
    expect(composerRule).toContain('position: absolute');
    expect(composerRule).toContain('z-index: 20');
    expect(composerRule).toContain('bottom: max(0.25rem, env(safe-area-inset-bottom)) !important');
    expect(newChatPageSource).toContain(
      'aglit-new-chat-composer-dock pointer-events-none absolute inset-x-0 z-20'
    );
  });

  it('does not rotate the inline narrow desktop surface', () => {
    expect(indexCss).not.toContain('width: 100cqh !important');
    expect(indexCss).not.toContain('height: 100cqw !important');
    expect(webRtcPlayerSource).toContain(
      "streamType === 'desktop' && renderSurfaceSize == null && metadataSurfaceSize != null"
    );
  });

  it('keeps the empty narrow composer compact', () => {
    const placeholderRule = readLastRule(
      '.aglit-new-chat-composer-input.pasted-content-input--clamped:empty::before'
    );
    const emptyInputRule = readLastRule(
      '.aglit-new-chat-composer-dock .aglit-new-chat-composer-input:empty'
    );

    expect(placeholderRule).toContain('-webkit-line-clamp: 1');
    expect(placeholderRule).toContain('white-space: nowrap');
    expect(placeholderRule).toContain('text-overflow: ellipsis');
    expect(emptyInputRule).toContain('height: 40px !important');
    expect(emptyInputRule).toContain('max-height: 40px !important');
    expect(emptyInputRule).toContain('overflow: hidden !important');
  });

  it('keeps the labeled Speak action from collapsing into the compact icon width', () => {
    expect(narrowLayoutCss).toContain(
      '.aglit-new-chat-composer-actions > button:not(.aglit-new-chat-speak-action)'
    );
    const speakRule = readBlock(
      narrowLayoutCss,
      '.aglit-new-chat-composer-actions > .aglit-new-chat-speak-action {'
    );
    expect(speakRule).toContain('min-width: 92px !important');
    expect(speakRule).toContain('width: auto !important');
    expect(speakRule).toContain('flex-shrink: 0 !important');
  });

  it('shrinks composer chrome without changing its overlay positioning', () => {
    const composerChromeRule = readBlock(narrowLayoutCss, '.aglit-new-chat-composer {');
    const composerDockRule = readBlock(narrowLayoutCss, '.aglit-new-chat-composer-dock {');

    expect(composerChromeRule).toContain('min-height: 60px !important');
    expect(composerChromeRule).toContain('border-radius: 22px !important');
    expect(composerDockRule).toContain('position: absolute');
    expect(composerDockRule).toContain('z-index: 20');
  });

  it('uses the horizontal spacing tokens for the bottom edge at each breakpoint', () => {
    expect(newChatPageSource).toContain('px-5 pb-5 pt-4 sm:px-7 sm:pb-7');
    expect(newChatPageSource).not.toContain('sm:pb-12');
  });

  it('prefers the chat attachment session for webrtc signaling on new chat streams', () => {
    expect(newChatPageSource).toContain(
      'signalingSessionId={attachmentSessionId ?? primaryStream.sessionId ?? undefined}'
    );
    expect(newChatPageSource).not.toContain(
      'signalingSessionId={primaryStream.sessionId ?? attachmentSessionId ?? undefined}'
    );
  });

  it('retries desktop autostart when a cross-tab lease expires', () => {
    expect(newChatPageSource).toContain('getDesktopAutostartLeaseRetryDelay');
    expect(newChatPageSource).toContain('desktopAutostartLeaseRetryTimerRef.current === null');
    expect(newChatPageSource).toContain('desktopAutostartLeaseRetryTimerRef.current = null');
    expect(newChatPageSource).toContain('setDesktopAutostartLeaseRetryVersion(version => version + 1)');
    expect(newChatPageSource).not.toContain('return () => window.clearTimeout(retryTimer)');
    expect(newChatPageSource).toContain('desktopAutostartLeaseRetryVersion,');
  });

  it('reserves the fixed fullscreen action rail without cropping the video surface', () => {
    expect(webRtcPlayerSource).toContain('const fullscreenActionRailWidth = floatingRightContent');
    expect(webRtcPlayerSource).toContain('width: `calc(100dvw - ${fullscreenActionRailWidth}px)`');
    expect(webRtcPlayerSource).toContain(
      'resolveTinyLandscapeContentGeometry(viewportSize, fullscreenActionRailWidth)'
    );
    expect(webRtcPlayerSource).toContain('data-aglit-fixed-action-rail="true"');
    expect(webRtcPlayerSource).toContain(
      "data-aglit-fixed-action-rail={floatingRightContent ? 'true' : undefined}"
    );
    expect(webRtcPlayerSource).toContain("isFullscreenLike ? 'fixed' : 'absolute'");
    expect(webRtcPlayerSource).toContain('data-testid="webrtc-live-stream-expand-button"');
    expect(indexCss).toContain('width: calc(100dvw - 92px) !important');
  });
});
