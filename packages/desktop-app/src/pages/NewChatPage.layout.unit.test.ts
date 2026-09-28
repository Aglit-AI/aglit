import fs from 'node:fs';
import path from 'node:path';

const indexCss = fs.readFileSync(path.resolve(__dirname, '../index.css'), 'utf8');
const webRtcPlayerSource = fs.readFileSync(
  path.resolve(__dirname, '../components/chat/live-stream/WebRTCLiveStreamPlayer.tsx'),
  'utf8'
);
const newChatPageSource = fs.readFileSync(path.resolve(__dirname, './NewChatPage.tsx'), 'utf8');
const webChatDockSource = fs.readFileSync(
  path.resolve(__dirname, '../components/chat/multi-chat/WebChatDock.tsx'),
  'utf8'
);
const remoteChatPageSource = fs.readFileSync(
  path.resolve(__dirname, './RemoteChatPage.tsx'),
  'utf8'
);
const tasksPageSource = fs.readFileSync(path.resolve(__dirname, './TasksPage.tsx'), 'utf8');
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
  it('preloads recent chats and the scoped task week before opening either panel', () => {
    expect(newChatPageSource).toContain('void preloadRecentConversations(10)');
    expect(newChatPageSource).toContain('!isRemoteAccessAuthReady()');
    expect(newChatPageSource).toContain('const taskDirectory = useTaskEmployeeDirectory(');
    expect(newChatPageSource).toContain('taskDirectory.collectionScope.deviceId');
    expect(newChatPageSource).toContain('rangeStart: taskWeekRange.start');
    expect(newChatPageSource).toContain('rangeEnd: taskWeekRange.end');
  });

  it('does not render task update summaries in primary routes', () => {
    expect(newChatPageSource).not.toContain('WorkspaceTaskReviewSummary');
    expect(newChatPageSource).not.toContain('reviewSummary=');
    expect(newChatPageSource).not.toContain('mobileReviewSummary=');
    expect(tasksPageSource).not.toContain('WorkspaceTaskReviewSummary');
    expect(tasksPageSource).not.toContain('data-tasks-review-summary-row="true"');
    expect(tasksPageSource).not.toContain('mobileReviewSummary=');
  });

  it('keeps concrete chat identity ahead of workspace and employee shell gates', () => {
    expect(newChatPageSource).toMatch(
      /isRemoteScopedPage\s*&&\s*!hasConcreteChatRoute\s*&&\s*!effectiveRemoteWorkspaceTaskScopeId/
    );
    expect(newChatPageSource).toContain(
      'if (selectedEmployeeRepairNeeded && !hasConcreteChatRoute)'
    );
    expect(newChatPageSource).toContain(
      'isRemoteScopedPage && isSelectedDeviceUnavailableError(remoteBootstrapError)'
    );
    expect(newChatPageSource).toContain('if (isRouteDeviceUnavailable)');
    expect(newChatPageSource).toContain('selector={remoteWorkspaceHeaderSelector}');
    expect(newChatPageSource).toContain('Retry device');
    expect(newChatPageSource).toContain('Choose another device');
  });

  it('keeps an explicit route device ahead of stale bootstrap employee selection', () => {
    expect(newChatPageSource).toContain(
      'const headerSelectorSelectedDeviceId =\n    routeDeviceId?.trim() ||\n    remoteHeaderSelectedDeviceId?.trim() ||'
    );
    expect(newChatPageSource).toContain(
      'const requestedHeaderRouteDeviceRefreshRef = React.useRef<string | null>(null)'
    );
    expect(newChatPageSource).toContain(
      'remoteHeaderSelectedDeviceId?.trim() === normalizedRouteDeviceId'
    );
  });

  it('opens remote new chat in a mini chat on wide screens and a concrete route on small screens', () => {
    const launchHandlerSource = newChatPageSource.slice(
      newChatPageSource.indexOf('const openLaunchedTextChat = React.useCallback('),
      newChatPageSource.indexOf('const handleRecentConversationClick = React.useCallback(')
    );
    expect(newChatPageSource).toContain('const shouldOpenNewChatAsMiniChat = React.useCallback(');
    expect(newChatPageSource).toContain(
      "typeof window !== 'undefined' && isFloatingChatViewport(window)"
    );
    expect(newChatPageSource).toContain('const openLaunchedTextChat = React.useCallback(');
    expect(launchHandlerSource).toContain('if (shouldOpenNewChatAsMiniChat())');
    expect(newChatPageSource).toContain('openLaunchedTextChat(resolvedSessionId, launchAgentId)');
    expect(launchHandlerSource).toContain(
      "openChatViewForSession(trimmedSessionId, {\n        mode: 'text',\n        agentId: trimmedAgentId,\n      });"
    );
    expect(launchHandlerSource.indexOf('if (shouldOpenNewChatAsMiniChat())')).toBeLessThan(
      launchHandlerSource.indexOf(
        "openChatViewForSession(trimmedSessionId, {\n        mode: 'text'"
      )
    );
    expect(webChatDockSource).toContain(
      "pendingLaunch?.dispatchState === 'retryable' && Boolean(pendingLaunch.message.trim())"
    );
    expect(webChatDockSource).toContain('initialMessage={getRetryableLaunchDraft(pendingLaunch)}');
  });

  it('labels a launched mini chat from the canonical session agent id', () => {
    expect(newChatPageSource).toContain('const resolveLaunchedAgentName = React.useCallback(');
    expect(newChatPageSource).toContain('const selectedEmployeeDisplayName =');
    expect(newChatPageSource).toContain(
      "(normalizedAgentId === agentId ? selectedEmployeeDisplayName.trim() : '')"
    );
    expect(newChatPageSource).toContain(
      'workspaceAgents.find(candidate => candidate.id === normalizedAgentId)'
    );
    expect(newChatPageSource).toContain(
      'agents.find(candidate => candidate.id === normalizedAgentId)'
    );
    expect(newChatPageSource).toContain(
      'participants: [{ id: trimmedAgentId, name: resolveLaunchedAgentName(trimmedAgentId) }]'
    );
    expect(newChatPageSource).not.toContain(
      "participants: [{ id: trimmedAgentId, name: agentDisplayName || 'Assistant' }]"
    );
    expect(newChatPageSource).toContain('employeeName={selectedEmployeeDisplayName}');
  });

  it('keeps existing chats in the established chat-owned stream layout', () => {
    expect(newChatPageSource).toContain('<NewChatFocusedStreamStage');
    expect(newChatPageSource).toContain('<RemoteChatPage');
    expect(newChatPageSource).toContain("rightChatPanelOpen ? 'is-chat-open' : ''");
    expect(newChatPageSource).not.toContain(
      "activeChatSessionId && !fullscreenLiveStreamId ? 'is-chat-only' : ''"
    );
    expect(newChatPageSource).not.toContain(
      "activeChatSessionId && (routeMode === 'text' || !hasPrimaryStreamStageSurface)"
    );
    expect(remoteChatPageSource).toContain('<ChatDialog');
    expect(chatDialogSource).toContain('aglit-public-stream-pane');
    expect(chatDialogSource).toContain('visibleCollapsedStreams');
    expect(chatDialogSource).toContain('chat-dialog-footer-theme');
    expect(chatDialogSource).toContain(
      'hasExplicitStreamSelection: hasExplicitPublicStreamExpansion'
    );
    expect(chatDialogSource).not.toContain('hasExplicitStreamSelection: Boolean(activeStreamId)');
    expect(chatDialogSource).toContain(
      'readPreferredRemoteChatDesktopSnapshot(publicStreamExpansionSessionKey)'
    );
    expect(chatDialogSource).toContain(
      "if (hasHandoffSnapshot || props.initialRemoteSurface === 'computer') {\n      setHasExplicitPublicStreamExpansion(true);"
    );
  });

  it('opens an empty mini chat when New chat is pressed from the blank new-chat page', () => {
    expect(newChatPageSource).toContain('const newMiniChatPromiseRef = React.useRef');
    expect(newChatPageSource).toContain(
      'if (shouldOpenNewChatAsMiniChat()) {\n      if (newMiniChatPromiseRef.current) {'
    );
    expect(newChatPageSource).toContain('const promise = createSession({ focus: false })');
    expect(newChatPageSource).toContain('openLaunchedTextChat(nextSessionId, nextAgentId);');
    expect(newChatPageSource).toContain('newMiniChatPromiseRef.current = promise;');
  });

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

  it('keeps safe-area-aware bottom breathing room around the web chat shell', () => {
    const paddedShellRule = readRule('.aglit-new-chat-main-shell-padded {');
    const widePaddedShellRule = readBlock(
      indexCss,
      '@media (min-width: 640px) {\n  .aglit-new-chat-main-shell-padded {'
    );

    expect(newChatPageSource).toContain(
      "'aglit-new-chat-main-shell-padded px-2 pt-2 sm:px-7 sm:pt-4'"
    );
    expect(paddedShellRule).toContain('max(0.5rem, env(safe-area-inset-bottom))');
    expect(widePaddedShellRule).toContain('max(1.75rem, env(safe-area-inset-bottom))');
    expect(newChatPageSource).not.toContain("'px-5 pb-0 pt-4 sm:px-7 sm:pb-0'");
  });

  it('uses desktop thumbnails on narrow surfaces until explicitly expanded', () => {
    expect(newChatPageSource).toContain('shouldUseCompactStreamThumbnails({');
    expect(newChatPageSource).toContain('hasLiveStream: Boolean(stableEmbeddedLiveStream)');
    expect(newChatPageSource).not.toContain('COMPACT_STREAM_STAGE_MAX_WIDTH_PX');
    expect(newChatPageSource).toContain(
      '(shouldUseCompactStreamStage ? null : stableEmbeddedLiveStream)'
    );
    expect(newChatPageSource).toContain('new-chat-compact-stream-thumbnails');
    expect(newChatPageSource).toContain(
      '!activeChatSessionId && shouldUseCompactStreamStage && compactDesktopPreview'
    );
    expect(newChatPageSource).not.toContain(
      'activeChatSessionId && compactDesktopPreview && !showConversationTextOnly'
    );
    expect(newChatPageSource).toContain(
      'additionalStreamPreview={compactDesktopPreview ?? undefined}'
    );
    expect(chatDialogSource).toContain('{props.additionalStreamPreview}');
  });

  it('persists mobile composer drafts within the active device and workspace scope', () => {
    expect(newChatPageSource).toContain("'aglit.mobile.composer-draft.v1'");
    expect(newChatPageSource).toContain('readMobileComposerDraft(mobileComposerDraftStorageKey)');
    expect(newChatPageSource).toContain(
      'persistMobileComposerDraft(mobileComposerDraftStorageKey, draft)'
    );
    expect(newChatPageSource).toContain(
      'mobileComposerDraftStorageKeyRef.current !== mobileComposerDraftStorageKey'
    );
    expect(newChatPageSource).toContain(
      "window.addEventListener('aglitMobileBridgeReady', handleMobileBridgeReady)"
    );
    expect(newChatPageSource).toContain(
      'mobileComposerDraftStorageKeyRef.current = mobileComposerDraftStorageKey'
    );
    expect(newChatPageSource).toContain(
      'setDraft(readMobileComposerDraft(mobileComposerDraftStorageKey))'
    );
  });

  it('renders desktop stream launch failures inline with recovery context and retry guidance', () => {
    const failureCardRule = readBlock(indexCss, '.aglit-new-chat-primary-loading-card.is-error {');

    expect(newChatPageSource).toContain("role={isFailure ? 'alert' : 'status'}");
    expect(newChatPageSource).toContain('Automatic recovery will retry the secure stream');
    expect(newChatPageSource).toContain('aria-label="Failed stream context"');
    expect(newChatPageSource).toContain("{ label: 'Device', value: deviceId?.trim() }");
    expect(newChatPageSource).toContain("{ label: 'Workspace', value: workspaceId?.trim() }");
    expect(newChatPageSource).toContain("{ label: 'Session', value: failureSessionId?.trim() }");
    expect(newChatPageSource).toContain('void handleConfiguredStreamAction(');
    expect(newChatPageSource).toContain("setDesktopStreamStartState('error');");
    expect(newChatPageSource).not.toContain(
      "setDesktopStreamStartState(shouldSuppressErrorToast ? 'idle' : 'error');"
    );
    expect(failureCardRule).toContain('max-width: min(560px, calc(100% - 32px))');
    expect(failureCardRule).toContain('align-items: flex-start');
  });

  it('only exposes stream thumbnails when more than one live stream exists', () => {
    expect(newChatPageSource).toContain('if (liveStreams.length <= 1) {');
    expect(newChatPageSource).toContain('return [];');
  });

  it('orders stream thumbnails by creation time with desktop and files pinned right', () => {
    expect(newChatPageSource).toContain('return streams.sort(compareStreamThumbnailOrder);');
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

  it('keeps desktop stream and chat panes side by side with a smooth resize', () => {
    expect(indexCss).toContain(
      '.aglit-remote-chat-layout .aglit-public-stream-chat-layout {\n    flex-direction: row;'
    );
    expect(indexCss).toContain('flex-basis 360ms cubic-bezier(0.22, 1, 0.36, 1)');
    expect(indexCss).toContain(
      '.aglit-remote-chat-layout .aglit-public-stream-resize-handle {\n    display: flex;'
    );
    expect(indexCss).toContain('@media (prefers-reduced-motion: reduce)');
  });

  it('shrinks the desktop stream before clipping the chat composer', () => {
    expect(chatDialogSource).toContain('flexShrink: shouldRenderPublicSplitLayout ? 1 : undefined');
    expect(chatDialogSource).toContain('flexShrink: 0,');
  });

  it('limits compact-height stream sizing to the stacked remote layout', () => {
    const stackedStreamRule = readBlock(
      narrowLayoutCss,
      '.aglit-remote-chat-layout\n    .aglit-public-stream-chat-layout-stacked\n    .aglit-public-stream-pane {'
    );

    expect(chatDialogSource).toContain('aglit-public-stream-chat-layout-stacked flex-col');
    expect(stackedStreamRule).toContain('max-height: 42dvh');
    expect(narrowLayoutCss).not.toContain(
      '.aglit-remote-chat-layout .aglit-public-stream-pane {\n    flex: 0 0 min(42dvh, 40dvw);'
    );
  });

  it('keeps one predictable close control in split stream layouts', () => {
    expect(chatDialogSource).toContain('showControls={!shouldRenderPublicSplitLayout}');
    expect(chatDialogSource).toContain('className="absolute right-2 top-2');
    expect(chatDialogSource).not.toContain("'right-12 top-2 h-8 w-8'");
  });

  it('uses safe-area-aware white footer padding on compact-height remote chats', () => {
    const footerRule = readBlock(
      narrowLayoutCss,
      '.aglit-remote-chat-layout .chat-dialog-footer-theme,'
    );

    expect(footerRule).toContain('background: #ffffff !important');
    expect(footerRule).toContain('max(0.5rem, env(safe-area-inset-bottom))');
    expect(footerRule).toContain('env(safe-area-inset-left)');
    expect(footerRule).toContain('env(safe-area-inset-right)');
  });

  it('does not render a resident stream thumbnail rail', () => {
    expect(newChatPageSource).not.toContain('aglit-new-chat-stream-preview-rail');
    expect(indexCss).not.toContain('.aglit-new-chat-stream-preview-rail');
  });

  it('keeps web shell padding until fullscreen stream mode takes over', () => {
    const shellMatches =
      newChatPageSource.match(
        /aglit-new-chat-main-shell[^\n]+px-2 pb-2 pt-2 sm:px-7 sm:pb-7 sm:pt-4/g
      ) ?? [];
    expect(shellMatches.length).toBeGreaterThanOrEqual(1);
    expect(newChatPageSource).toContain(
      "'aglit-new-chat-main-shell-padded px-2 pt-2 sm:px-7 sm:pt-4'"
    );
    expect(newChatPageSource).not.toMatch(/aglit-new-chat-main-shell[^\n]+(?:pl-|pr-)/);
  });

  it('overlays the composer on the desktop stream without covering the action rail', () => {
    const stageRule = readRule('.aglit-new-chat-stream-stage {');
    const composerRule = readRule('.aglit-new-chat-composer-dock {');

    expect(stageRule).toContain('position: relative');
    expect(stageRule).toContain('inset: auto');
    expect(stageRule).toContain('flex: 1 1 auto');
    expect(stageRule).toContain('min-height: 0');
    expect(stageRule).toContain('z-index: 0');
    expect(stageRule).not.toMatch(/(^|\n)\s*height:/);
    expect(stageRule).not.toContain('aspect-ratio:');
    expect(composerRule).toContain('position: absolute');
    expect(composerRule).toContain('inset-inline: 0');
    expect(composerRule).toContain('z-index: 20');
    expect(composerRule).toContain('bottom: max(0.5rem, env(safe-area-inset-bottom))');
    expect(composerRule).toContain('background: transparent');
    expect(composerRule).toContain('padding-right: max(7.25rem, env(safe-area-inset-right))');
    expect(newChatPageSource).toContain('aglit-new-chat-composer-surface pointer-events-auto');
    expect(indexCss).not.toContain('--aglit-new-chat-composer-height');
    expect(newChatPageSource).not.toContain('setComposerDockElement');
    expect(stageRule).not.toContain('ResizeObserver');
  });

  it('keeps compact chat and stream frames inside the available height', () => {
    expect(newChatPageSource).toContain('rounded-[12px] border-0 bg-white sm:rounded-[20px]');
    expect(newChatPageSource).toContain(
      'aglit-new-chat-desktop-frame relative flex h-full min-h-0 flex-col overflow-hidden'
    );
    expect(newChatPageSource).not.toContain('min-h-[420px]');
  });

  it('keeps the composer over the stream at narrow and mobile sizes', () => {
    const frameRule = readBlock(
      narrowLayoutCss,
      '.aglit-new-chat-desktop-frame.has-mobile-stream:not(.is-mobile-stream-expanded) {'
    );
    const stageRule = readBlock(
      narrowLayoutCss,
      '.aglit-new-chat-desktop-frame.has-mobile-stream:not(.is-mobile-stream-expanded)\n    .aglit-new-chat-stream-stage {'
    );
    const composerRule = readBlock(narrowLayoutCss, '.aglit-new-chat-composer-dock {');

    expect(frameRule).toContain('position: relative');
    expect(frameRule).toContain('display: flex');
    expect(frameRule).toContain('flex-direction: column');
    expect(frameRule).toContain('border-radius: 12px !important');
    expect(stageRule).toContain('position: relative');
    expect(stageRule).toContain('inset: auto');
    expect(stageRule).toContain('flex: 1 1 auto');
    expect(stageRule).toContain('z-index: 0');
    expect(stageRule).not.toMatch(/(^|\n)\s*height:/);
    expect(stageRule).not.toContain('aspect-ratio:');
    expect(composerRule).toContain('position: absolute');
    expect(composerRule).toContain('inset-inline: 0');
    expect(composerRule).toContain('z-index: 20');
    expect(composerRule).toContain('bottom: max(0.25rem, env(safe-area-inset-bottom)) !important');
    expect(composerRule).toContain('background: transparent');
    expect(composerRule).toContain(
      'padding-right: max(6.75rem, env(safe-area-inset-right)) !important'
    );
    expect(newChatPageSource).toContain('aglit-new-chat-composer-dock pointer-events-none z-20');
  });

  it('does not rotate the inline narrow desktop surface', () => {
    expect(indexCss).not.toContain('width: 100cqh !important');
    expect(indexCss).not.toContain('height: 100cqw !important');
    expect(webRtcPlayerSource).toContain(
      "streamType === 'desktop' && renderSurfaceSize == null && metadataSurfaceSize != null"
    );
  });

  it('keeps fullscreen stream rotation on the explicit web control', () => {
    expect(mobileAppSource).not.toContain('OrientationLockModule?.lockLandscape?.()');
    expect(mobileAppSource).toContain('OrientationLockModule?.unlockAll()');
    expect(webRtcPlayerSource).toContain('!manualLandscapeRotation || isPhysicalLandscapeViewport');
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

  it('shrinks composer chrome without leaving the stream overlay', () => {
    const composerChromeRule = readBlock(narrowLayoutCss, '.aglit-new-chat-composer {');
    const composerActionsRule = readBlock(narrowLayoutCss, '.aglit-new-chat-composer-actions {');
    const composerInputRule = readBlock(
      narrowLayoutCss,
      '.aglit-new-chat-composer-dock .aglit-new-chat-composer-input {'
    );
    const composerDockRule = readBlock(narrowLayoutCss, '.aglit-new-chat-composer-dock {');

    expect(composerChromeRule).toContain('min-height: 84px !important');
    expect(composerChromeRule).toContain('border-radius: 12px !important');
    expect(composerChromeRule).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(composerActionsRule).toContain('position: static !important');
    expect(composerActionsRule).toContain('justify-self: end');
    expect(composerInputRule).toContain('width: 100% !important');
    expect(composerInputRule).toContain('padding: 12px !important');
    expect(composerInputRule).not.toContain('padding-right: 9.5rem');
    expect(composerDockRule).toContain('position: absolute');
    expect(composerDockRule).toContain(
      'bottom: max(0.25rem, env(safe-area-inset-bottom)) !important'
    );
    expect(composerDockRule).toContain('z-index: 20');
  });

  it('keeps the web stream framed while the composer retains its safe-area inset', () => {
    expect(newChatPageSource).toContain('px-2 pb-2 pt-2 sm:px-7 sm:pb-7 sm:pt-4');
    expect(newChatPageSource).not.toContain('px-5 pb-0 pt-4 sm:px-7 sm:pb-0');
    expect(indexCss).toContain('bottom: max(0.5rem, env(safe-area-inset-bottom))');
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

  it('keeps one full-page chat and stream subtree mounted across presentation changes', () => {
    expect(newChatPageSource).not.toContain('activeChatSessionId && !fullscreenLiveStreamId ? (');
    expect(newChatPageSource).toContain(
      'activeChatSessionId && shouldShowConcreteChatRuntimeLoading ? ('
    );
    expect(newChatPageSource).toContain("rightChatPanelOpen ? 'is-chat-open' : ''");
    expect(newChatPageSource).not.toContain(
      "activeChatSessionId && !fullscreenLiveStreamId ? 'is-chat-only' : ''"
    );
    expect(newChatPageSource).toContain('key={activeChatSessionId}');
    expect(newChatPageSource).toContain('embeddedPanel={true}');
    expect(newChatPageSource.match(/<RemoteChatPage/g) ?? []).toHaveLength(1);
    expect(indexCss).toContain(
      '.aglit-new-chat-desktop-frame.is-chat-only .aglit-new-chat-stream-stage'
    );
    expect(remoteChatPageSource).toContain('const remoteChatDialogKey = sessionIdParam');
    expect(remoteChatPageSource).not.toContain(
      'const remoteChatDialogKey = isRemoteWorkspaceStreamSurface'
    );
  });

  it('opens stream thumbnail selections in true fullscreen on compact screens', () => {
    expect(newChatPageSource).toContain('if (isCompactStreamViewport) {');
    expect(newChatPageSource).toContain('setFullscreenLiveStreamId(streamId);');
    expect(newChatPageSource).toContain('handleFocusLiveStream(targetSessionId, streamId, {');
    expect(newChatPageSource).toContain('onOpenStream={handleOpenStreamFromStage}');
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
    const fullscreenDesktopRules = readBlock(
      indexCss,
      '@media (min-width: 961px) {\n  .aglit-new-chat-desktop-frame.is-stream-fullscreen.is-chat-open'
    );
    const fullscreenOpenStageRule = readBlock(
      fullscreenDesktopRules,
      '.aglit-new-chat-desktop-frame.is-stream-fullscreen.is-chat-open\n    .aglit-new-chat-stream-stage.is-chat-open {'
    );
    const drawerRule = readBlock(
      indexCss.slice(indexCss.search(/^\.aglit-new-chat-drawer \{/m)),
      '.aglit-new-chat-drawer {'
    );

    expect(openStageRule).toContain(
      'right: min(var(--aglit-new-chat-panel-width, 380px), calc(100vw - 2rem))'
    );
    expect(openStageRule).toContain('width: auto');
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
    expect(webRtcPlayerSource).toContain('onTouchEnd={handleFullscreenButtonEvent}');
    expect(indexCss).toContain('width: calc(100dvw - 92px) !important');
  });

  it('keeps the desktop stream expand control large enough for touch and pointer input', () => {
    expect(webRtcPlayerSource).toContain('flex h-11 w-11 items-center justify-center rounded-lg');
    expect(webRtcPlayerSource).toContain('<Maximize size={20} />');
  });
});
