import fs from 'node:fs';
import path from 'node:path';

const indexCss = fs.readFileSync(path.resolve(__dirname, '../index.css'), 'utf8');
const webRtcPlayerSource = fs.readFileSync(
  path.resolve(__dirname, '../components/chat/live-stream/WebRTCLiveStreamPlayer.tsx'),
  'utf8'
);
const newChatPageSource = fs.readFileSync(path.resolve(__dirname, './NewChatPage.tsx'), 'utf8');
const mobileAppSource = fs.readFileSync(
  path.resolve(__dirname, '../../../mobile-app/App.tsx'),
  'utf8'
);
const mobileWebViewSurfaceSource = fs.readFileSync(
  path.resolve(
    __dirname,
    '../../../mobile-app/components/pages/MobileAuthenticatedWebViewPage.tsx'
  ),
  'utf8'
);
const chatDialogSource = fs.readFileSync(
  path.resolve(__dirname, '../components/chat/dialog/ChatDialog.tsx'),
  'utf8'
);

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
  it('uses /tasks for the browser-hosted header Tasks link', () => {
    expect(newChatPageSource).toContain("} else {\n      url.pathname = '/tasks';\n    }");
  });

  it('uses the resolved selected-agent phrases in the rotating composer placeholder', () => {
    const resolvedPhraseReferences =
      newChatPageSource.match(/remoteResolvedContext\?\.resolvedAgentExamplePhrases/g) ?? [];

    expect(resolvedPhraseReferences.length).toBeGreaterThanOrEqual(4);
    expect(newChatPageSource).toContain(
      'const rotatingComposerExamplePhrase = useIntervalRotation('
    );
    expect(newChatPageSource).toContain("return buildTryPhraseLabel(\n        'Try asking'");
    expect(newChatPageSource).toContain('return `Message ${agentDisplayName}`;');
  });

  it('keeps mobile loading truthful until the embedded chat reports render readiness', () => {
    expect(mobileAppSource).toContain(
      'const [isMobileWebViewRenderReady, setIsMobileWebViewRenderReady] = useState(false);'
    );
    expect(mobileAppSource).toContain('setChatReady: handleMobileWebViewRenderReady,');
    expect(mobileAppSource).toContain('isReady={isMobileWebViewRenderReady}');
    expect(mobileAppSource).toContain('handleMobileWebViewRenderReady(false);');
    expect(mobileAppSource).not.toContain('handleMobileWebViewRenderReady(true, {');
    expect(mobileAppSource).not.toContain(
      'onLoadEnd={() => {\n          setIsRestoringSession(false);'
    );
    expect(mobileWebViewSurfaceSource).toContain('{!isReady ? (');
    expect(mobileWebViewSurfaceSource).toContain("pointerEvents={isReady ? 'auto' : 'none'}");
  });

  it('clears mobile restore state only after render readiness', () => {
    expect(mobileAppSource).toMatch(/if \(ready\) \{\s+setIsRestoringSession\(false\);/);
    expect(mobileAppSource).toContain(
      'setIsMobileWebViewRenderReady(false);\n  }, [mobileWebChatStableTargetKey, webViewReloadKey]);'
    );
  });

  it('keeps the employee shell visible while a concrete chat waits for device runtime auth', () => {
    expect(newChatPageSource).toContain('const isConcreteChatRuntimePending = Boolean(');
    expect(newChatPageSource).toContain('title="Loading conversation"');
    expect(newChatPageSource).toContain('subtitle="Connecting to the selected device"');
    expect(newChatPageSource).toContain('role="status" aria-live="polite"');
  });

  it('keeps the primary desktop live on compact and mobile surfaces', () => {
    expect(newChatPageSource).toContain('const shouldUseCompactStreamStage = false;');
    expect(newChatPageSource).toContain(
      'expandedLiveStream ?? (shouldUseCompactStreamStage ? null : embeddedLiveStream)'
    );
    expect(newChatPageSource).toContain(
      'attachmentSessionId === PENDING_NEW_CHAT_SESSION_KEY && !primaryStream.sessionId'
    );
    expect(newChatPageSource).toMatch(
      /import\s*\{[\s\S]*?\bdetectMobileEmbed\b[\s\S]*?\}\s*from ['"](?:@\/|\.\.\/)utils\/mobileEmbed['"];/
    );
    expect(newChatPageSource).toContain(
      'liveStreams.find(isDesktopLiveStream) ?? liveStreams[0] ?? null'
    );
    expect(newChatPageSource).toContain('isRemoteScopedRoute || isMobileEmbeddedNewChat');
    expect(newChatPageSource).not.toContain('compactThumbnailsOnly');
    expect(newChatPageSource).not.toContain('new-chat-compact-stream-thumbnails');
  });

  it('only exposes stream thumbnails when more than one live stream exists', () => {
    expect(newChatPageSource).toContain('if (liveStreams.length <= 1) {');
    expect(newChatPageSource).toContain('return [];');
  });

  it('marks the desktop stream session active as soon as autostart resolves it', () => {
    expect(newChatPageSource).toContain(
      'markOptimisticRemoteSessionActive(sessionId, targetAgentId, agentDisplayName);'
    );
  });

  it('normalizes legacy slate chat cards to the monochrome remote theme', () => {
    expect(indexCss).toContain(".aglit-remote-chat-light-theme [class*='bg-slate-900']");
    expect(indexCss).toContain(".aglit-new-chat-embedded-panel [class*='bg-slate-900']");
    expect(indexCss).toContain(
      ".aglit-remote-chat-light-theme [class*='bg-slate-'][class*='text-white']"
    );
    expect(indexCss).toContain('background: #ffffff !important');
    expect(indexCss).toContain('color: #171717 !important');
  });

  it('keeps the split stream gutter black inside the light chat shell', () => {
    expect(chatDialogSource).toContain('aglit-public-stream-resize-handle relative z-20 flex w-7');
    expect(chatDialogSource).toContain(
      'aglit-public-stream-resize-handle relative z-20 hidden w-7'
    );
    const gutterRule = readRule(
      '.aglit-remote-chat-light-theme .aglit-public-stream-resize-handle,'
    );
    expect(gutterRule).toContain('background: #020617 !important');
  });

  it('keeps compact thumbnail letterboxing black', () => {
    const compactThumbnailRule = readRule(
      '.aglit-new-chat-stream-preview-rail.is-compact-thumbnail-grid > button {'
    );
    expect(compactThumbnailRule).toContain('background: #000');
    expect(indexCss).toContain('object-fit: contain !important');
    expect(indexCss).toContain("[data-aglit-remote-stream-media='true']");
  });

  it('keeps standard shell padding until fullscreen stream mode takes over', () => {
    const shellMatches =
      newChatPageSource.match(/aglit-new-chat-main-shell[^\n]+px-5 pb-5 pt-4 sm:px-7 sm:pb-7/g) ??
      [];
    expect(shellMatches).toHaveLength(1);
    expect(newChatPageSource).toContain(
      "fullscreenLiveStreamId ? 'p-0' : 'px-5 pb-5 pt-4 sm:px-7 sm:pb-7'"
    );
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
    expect(stageRule).not.toContain('ResizeObserver');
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
    expect(emptyInputRule).toContain('height: 48px !important');
    expect(emptyInputRule).toContain('max-height: 48px !important');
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
    expect(speakRule).toContain('min-width: 80px !important');
    expect(speakRule).toContain('width: auto !important');
    expect(speakRule).toContain('flex-shrink: 0 !important');
  });

  it('shrinks composer chrome without changing its overlay positioning', () => {
    const composerChromeRule = readBlock(narrowLayoutCss, '.aglit-new-chat-composer {');
    const composerActionsRule = readBlock(narrowLayoutCss, '.aglit-new-chat-composer-actions {');
    const composerInputRule = readBlock(
      narrowLayoutCss,
      '.aglit-new-chat-composer-dock .aglit-new-chat-composer-input {'
    );
    const composerDockRule = readBlock(narrowLayoutCss, '.aglit-new-chat-composer-dock {');

    expect(composerChromeRule).toContain('min-height: 84px !important');
    expect(composerChromeRule).toContain('border-radius: 22px !important');
    expect(composerChromeRule).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(composerActionsRule).toContain('position: static !important');
    expect(composerActionsRule).toContain('justify-self: end');
    expect(composerInputRule).toContain('width: 100% !important');
    expect(composerInputRule).toContain('padding: 12px !important');
    expect(composerInputRule).not.toContain('padding-right: 9.5rem');
    expect(composerDockRule).toContain('position: absolute');
    expect(composerDockRule).toContain('z-index: 20');
  });

  it('uses the horizontal spacing tokens for the bottom edge at each breakpoint', () => {
    expect(newChatPageSource).toContain('px-5 pb-5 pt-4 sm:px-7 sm:pb-7');
    expect(newChatPageSource).not.toContain('sm:pb-12');
  });

  it('prefers the stream session for webrtc signaling on new chat streams', () => {
    expect(newChatPageSource).toContain(
      'signalingSessionId={primaryStream.sessionId ?? attachmentSessionId ?? undefined}'
    );
    expect(newChatPageSource).toContain(
      'attachmentSessionId === PENDING_NEW_CHAT_SESSION_KEY && !primaryStream.sessionId'
    );
    expect(newChatPageSource).not.toContain(
      'signalingSessionId={attachmentSessionId ?? primaryStream.sessionId ?? undefined}'
    );
  });

  it('hydrates and retries WebRTC immediately when a visual stream is selected', () => {
    expect(newChatPageSource).toContain(
      'requestWebRtcRetryForStream(getWebRtcLiveStreamKey(targetSessionId, streamId));'
    );
    expect(newChatPageSource).toContain(
      'forceHydrateLiveStreams(targetSessionId, stableSessionLaunchAgentId);'
    );
  });

  it('shows the OS-level keyboard hint only while the primary stream is loading', () => {
    expect(newChatPageSource).toContain(
      "const isPrimaryStreamStageLoading = streamStagePrimaryLaunchState === 'starting'"
    );
    expect(newChatPageSource).toContain(
      'desktopBrowserShortcutKey && isPrimaryStreamStageLoading ? ('
    );
    expect(newChatPageSource).not.toContain('desktopBrowserShortcutKey ? (');
    const hintIndex = newChatPageSource.indexOf(
      'desktopBrowserShortcutKey && isPrimaryStreamStageLoading ? ('
    );
    const composerIndex = newChatPageSource.indexOf('<NewChatComposer', hintIndex);
    expect(hintIndex).toBeGreaterThanOrEqual(0);
    expect(composerIndex).toBeGreaterThan(hintIndex);
  });

  it('keeps fullscreen stream-only and signaling stable when chat state changes', () => {
    expect(newChatPageSource).toContain("fullscreenLiveStreamId ? 'is-stream-fullscreen' : ''");
    expect(newChatPageSource).toContain(
      'signalingSessionId={primaryStream.sessionId ?? attachmentSessionId ?? undefined}'
    );
    expect(newChatPageSource).not.toContain(
      'signalingSessionId={attachmentSessionId ?? primaryStream.sessionId ?? undefined}'
    );
    expect(newChatPageSource).not.toContain(
      'if (!liveStreams.some(stream => stream.streamId === fullscreenLiveStreamId))'
    );
  });

  it('suppresses the nested public stream pane inside the outer chat drawer', () => {
    const drawerIndex = newChatPageSource.indexOf('className={`aglit-new-chat-drawer');
    expect(drawerIndex).toBeGreaterThanOrEqual(0);
    const drawerSource = newChatPageSource.slice(drawerIndex, drawerIndex + 2_500);
    expect(drawerSource).toContain('embeddedPanel={true}');
    expect(drawerSource).not.toContain('embeddedPanel={false}');
  });

  it('opens the visible chat panel from the current-path session fallback', () => {
    expect(newChatPageSource).toContain(
      'const concreteRouteSessionId = activeRouteSessionId ?? getCurrentPathChatSessionId()'
    );
    expect(newChatPageSource).toContain(
      'const localChatPathMatch = /^\\/chats\\/([^/]+)\\/?$/.exec(pathname);'
    );
    expect(newChatPageSource).toContain('sessionId = decodeURIComponent(encodedSessionId);');
    expect(newChatPageSource).toContain('const activeChatSessionId = concreteRouteSessionId;');
    expect(newChatPageSource).not.toContain('const activeChatSessionId = activeRouteSessionId;');
  });

  it('keeps the chat resizable while the desktop stream remains fullscreen', () => {
    const standaloneOpenStageIndex = indexCss.search(
      /^\.aglit-new-chat-stream-stage\.is-chat-open \{/m
    );
    expect(standaloneOpenStageIndex).toBeGreaterThanOrEqual(0);
    const openStageRule = readBlock(
      indexCss.slice(standaloneOpenStageIndex),
      '.aglit-new-chat-stream-stage.is-chat-open {'
    );
    const fullscreenOpenStageRule = readRule(
      '.aglit-new-chat-desktop-frame.is-stream-fullscreen.is-chat-open\n  .aglit-new-chat-stream-stage.is-chat-open {'
    );
    const drawerRule = readRule('.aglit-new-chat-drawer {');

    expect(openStageRule).toContain(
      'right: min(var(--aglit-new-chat-panel-width, 380px), calc(100vw - 2rem))'
    );
    expect(fullscreenOpenStageRule).toContain(
      'right: min(var(--aglit-new-chat-panel-width, 380px), calc(100vw - 2rem))'
    );
    expect(fullscreenOpenStageRule).toContain('width: auto');
    expect(drawerRule).toContain('border-radius: 0 12px 12px 0 !important');
    expect(indexCss).toContain(
      '.aglit-new-chat-desktop-frame.is-chat-open .aglit-new-chat-stream-primary'
    );
    expect(newChatPageSource).toContain("rightChatPanelOpen\n                    ? 'translate-x-0");
    expect(newChatPageSource).toContain('aria-hidden={!rightChatPanelOpen}');
    expect(newChatPageSource).not.toContain('rightChatPanelOpen && !fullscreenLiveStreamId');
  });

  it('retries desktop autostart when a cross-tab lease expires', () => {
    expect(newChatPageSource).toContain('getDesktopAutostartLeaseRetryDelay');
    expect(newChatPageSource).toContain('desktopAutostartLeaseRetryTimerRef.current === null');
    expect(newChatPageSource).toContain('desktopAutostartLeaseRetryTimerRef.current = null');
    expect(newChatPageSource).toContain(
      'setDesktopAutostartLeaseRetryVersion(version => version + 1)'
    );
    expect(newChatPageSource).not.toContain('return () => window.clearTimeout(retryTimer)');
    expect(newChatPageSource).toContain('desktopAutostartLeaseRetryVersion,');
  });

  it('rate-limits desktop autostart failures instead of retrying on every render', () => {
    expect(newChatPageSource).toContain('DESKTOP_AUTOSTART_FAILURE_RETRY_DELAYS_MS');
    expect(newChatPageSource).toContain('const scheduleFailureRetry = () =>');
    expect(newChatPageSource).toContain('desktopAutostartFailureCountsRef.current');
    expect(newChatPageSource).toContain('scheduleFailureRetry();');
    expect(newChatPageSource).not.toContain(
      "console.warn('[NewChatPage] Failed to autostart desktop stream:', error);\n        desktopStreamAutostartSessionRef.current = null"
    );
  });

  it('leaves concrete existing-chat desktop startup to the mounted chat surface', () => {
    expect(newChatPageSource).toContain(
      '!shouldAutostartDesktopStream ||\n      concreteRouteSessionId ||'
    );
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
    expect(webRtcPlayerSource).toContain("usesViewportFullscreen ? 'fixed' : 'absolute'");
    expect(webRtcPlayerSource).toContain(
      'const usesViewportFullscreen = isFullscreenLike && !(isFullscreenOverride && onToggleFullscreen)'
    );
    expect(webRtcPlayerSource).toContain('width: `calc(100% - ${fullscreenActionRailWidth}px)`');
    expect(webRtcPlayerSource).toContain('data-testid="webrtc-live-stream-expand-button"');
    expect(indexCss).toContain('width: calc(100dvw - 92px) !important');
  });
});
