import { Dialog } from '../../Dialog';
import type { DeviceControlAction } from '@aglit-ai/types/device-control';
import { isMobileNativeRuntimeView } from '../../../api/private-native-runtime';
import { ToolPillIcon } from '../shared/ToolPillIcon';
import { useTypedTranslation } from '@/i18n';

import { useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { StreamChatActionsContext } from './StreamChatActionsContext';
import { useOpenWindowedChat } from '../new-chat/WindowedChatButton';
import { ASK_ONCALL_TITLE } from '../new-chat/AskOncallButton';
import { useWebChatDockStore } from '../../../stores/webChatDockStore';

import {
  AppWindow,
  Bot,
  Camera,
  ArrowLeft,
  ChevronLeft,
  ChevronsDownUp,
  Clipboard,
  ClipboardPaste,
  Copy,
  History,
  Home,
  Keyboard,
  LockKeyhole,
  Maximize,
  MessageCircle,
  MessageSquarePlus,
  Mic,
  MicOff,
  Minimize,
  Mouse,
  Pencil,
  Power,
  RotateCw,
  Terminal,
  Volume,
  Volume2,
  VolumeX,
} from 'lucide-react';

import { detectMobileEmbed } from '../../../utils/mobileEmbed';
import { isPhoneSizedStreamViewport, PHONE_STREAM_SAFE_AREA_BOTTOM } from './mobileStreamControlLayout';
import { readDesktopCredentialAuthFingerprint } from './useDesktopWebAuthnViewer';
import {
  EDITING_KEYS,
  FUNCTION_KEYS,
  NAVIGATION_KEYS,
  isKeyboardCaptureEnterInputType,
} from './webRtcLiveStreamShared';

type WebRtcLiveStreamHeaderControlsProps = {
  handleFixedKey: (key: string) => void;
  handleNativeKeyboardKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
  handlePlatformShortcut: (shortcut: 'secure-attention') => void;
  handleRemoteControlCopyShortcut: () => void;
  handleRemoteCopyShortcut: () => void;
  handleRemotePasteShortcut: () => void;
  handleReturnKeySubmit: () => void;
  handleSearchShortcut: () => void;
  handleTypeSubmit: () => void;
  framesVisible?: boolean;
  isInteractive: boolean;
  textInputSupported?: boolean;
  pointerInputSupported?: boolean;
  isPreview: boolean;
  modifierPanelRows: Array<{ key: string; label: string }>;
  onOpenAppPicker?: () => void;
  onOpenChat?: () => void;
  onOpenComputer?: () => void;
  onOpenTerminal?: () => void;
  onToggleFullscreen?: () => void;
  consolidatedDesktopChrome?: boolean;
  onToggleStreamRotation?: () => void;
  onToggleFramesVisible?: () => void;
  onToggleMicrophone?: () => void;
  onToggleSpeaker?: () => void;
  onFillPassword?: (value: string) => Promise<void>;
  passwordScopeKey?: string;
  pendingModifier: string | null;
  pendingModifierLabel: string | null;
  panelPlacement?: 'header' | 'dock-left';
  pointerMode: 'touch' | 'trackpad';
  sendPreviewLabel: string;
  setPointerMode: React.Dispatch<React.SetStateAction<'touch' | 'trackpad'>>;
  setShowTypePanel: React.Dispatch<React.SetStateAction<boolean>>;
  setTypeInput: React.Dispatch<React.SetStateAction<string>>;
  showTypePanel: boolean;
  isFullscreenLike?: boolean;
  isStreamRotated?: boolean;
  keyboardPanelHost?: HTMLElement | null;
  portalInlineKeyboardPanel?: boolean;
  showDesktopActionControls?: boolean;
  showAppPickerControl?: boolean;
  hidePointerMode?: boolean;
  phoneControls?: boolean;
  deviceHardwareButtons?: readonly DeviceControlAction[];
  onDeviceHardwareButton?: (id: string) => void;
  onCaptureScreenshot?: () => void;
  annotationEnabled?: boolean;
  onToggleAnnotation?: () => void;
  onClearAnnotations?: () => void;
  microphoneEnabled?: boolean;
  speakerEnabled?: boolean;
  speakerError?: string;
  typeInput: string;
  typeInputRef: React.MutableRefObject<HTMLInputElement | null>;
};

export function WebRtcLiveStreamHeaderControls({
  handleFixedKey,
  handleNativeKeyboardKeyDown,
  handlePlatformShortcut,
  handleRemoteControlCopyShortcut,
  handleRemoteCopyShortcut,
  handleRemotePasteShortcut,
  handleReturnKeySubmit,
  handleTypeSubmit,
  framesVisible = false,
  isInteractive,
  textInputSupported = true,
  pointerInputSupported = true,
  isPreview,
  modifierPanelRows,
  onOpenAppPicker,
  onOpenChat,
  onOpenTerminal,
  onToggleFullscreen,
  consolidatedDesktopChrome = false,
  onToggleStreamRotation,
  onToggleFramesVisible,
  onToggleMicrophone,
  onToggleSpeaker,
  onFillPassword,
  passwordScopeKey,
  pendingModifier,
  pendingModifierLabel,
  panelPlacement = 'header',
  pointerMode,
  sendPreviewLabel,
  setPointerMode,
  setShowTypePanel,
  setTypeInput,
  showTypePanel,
  isFullscreenLike = false,
  isStreamRotated = false,
  keyboardPanelHost = null,
  portalInlineKeyboardPanel = false,
  showDesktopActionControls = true,
  showAppPickerControl = true,
  hidePointerMode = false,
  phoneControls = false,
  deviceHardwareButtons,
  onDeviceHardwareButton,
  onCaptureScreenshot,
  annotationEnabled = false,
  onToggleAnnotation,
  onClearAnnotations,
  microphoneEnabled = false,
  speakerEnabled = false,
  speakerError,
  typeInput,
  typeInputRef,
}: WebRtcLiveStreamHeaderControlsProps) {
  const { t } = useTypedTranslation();
  const streamChatActions = useContext(StreamChatActionsContext);
  const anyWindowedChatExpanded = useWebChatDockStore(state => state.chats.some(chat => !chat.minimized));
  const toggleWindowedChatBodies = useWebChatDockStore(state => state.toggleChatBodies);
  const { openChat: openWindowedChat, busy: openingWindowedChat } = useOpenWindowedChat(
    streamChatActions?.employeeId,
    streamChatActions?.deviceId
  );
  const [showAdvancedKeys, setShowAdvancedKeys] = useState(false);
  const [showPasswordPanel, setShowPasswordPanel] = useState(false);
  const [modeToast, setModeToast] = useState<string | null>(null);
  const [controlListFade, setControlListFade] = useState({ start: false, end: false });
  const controlListRef = useRef<HTMLDivElement | null>(null);
  const previousPointerModeRef = useRef(pointerMode);
  const [passwordStatus, setPasswordStatus] = useState('');
  const passwordInputRef = useRef<HTMLInputElement | null>(null);
  const passwordInputId = useId();
  const passwordSendingRef = useRef(false);
  const passwordScopeRef = useRef(0);
  const passwordAuthRef = useRef<string | null>(null);
  useEffect(() => {
    const clear = () => {
      if (passwordInputRef.current) passwordInputRef.current.value = '';
      passwordScopeRef.current += 1;
      passwordAuthRef.current = null;
      setShowPasswordPanel(false);
    };
    if (!isInteractive) clear();
    const onHidden = () => {
      if (!document.hidden) return;
      // A native AutoFill provider may briefly cover the WebView. Keep its
      // target mounted, but retain no already-entered secret while hidden.
      if (passwordInputRef.current) passwordInputRef.current.value = '';
      passwordScopeRef.current += 1;
    };
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', clear);
    return () => {
      if (passwordInputRef.current) passwordInputRef.current.value = '';
      passwordScopeRef.current += 1;
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', clear);
    };
  }, [isInteractive, passwordScopeKey]);
  useEffect(() => {
    if (!showPasswordPanel) return;
    const timer = window.setInterval(() => {
      if (passwordAuthRef.current !== readDesktopCredentialAuthFingerprint()) {
        if (passwordInputRef.current) passwordInputRef.current.value = '';
        passwordAuthRef.current = null;
        passwordScopeRef.current += 1;
        setShowPasswordPanel(false);
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [showPasswordPanel]);
  const nativeKeyboardInputRef = useRef<HTMLTextAreaElement | null>(null);
  const keyboardPanelRef = useRef<HTMLDivElement | null>(null);
  const isWindowsLike = modifierPanelRows.some(item => item.key === 'alt');
  const isTouchLayout = useMemo(() => {
    if (typeof window === 'undefined') {
      return false;
    }
    if (detectMobileEmbed()) {
      return true;
    }
    const coarsePointer = window.matchMedia?.('(pointer: coarse)').matches ?? false;
    const noHover = window.matchMedia?.('(hover: none)').matches ?? false;
    const touchPoints =
      typeof navigator !== 'undefined' && typeof navigator.maxTouchPoints === 'number'
        ? navigator.maxTouchPoints
        : 0;
    return coarsePointer || noHover || touchPoints > 0;
  }, []);
  const [isPhysicalLandscapeViewport, setIsPhysicalLandscapeViewport] = useState(() =>
    typeof window === 'undefined' ? false : window.innerWidth > window.innerHeight
  );
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window === 'undefined' ? Number.POSITIVE_INFINITY : window.innerWidth
  );
  const [viewportHeight, setViewportHeight] = useState(() =>
    typeof window === 'undefined' ? Number.POSITIVE_INFINITY : window.innerHeight
  );
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const updateOrientation = () => {
      setIsPhysicalLandscapeViewport(window.innerWidth > window.innerHeight);
      setViewportWidth(window.innerWidth);
      setViewportHeight(window.innerHeight);
    };
    updateOrientation();
    window.addEventListener('resize', updateOrientation);
    window.addEventListener('orientationchange', updateOrientation);
    return () => {
      window.removeEventListener('resize', updateOrientation);
      window.removeEventListener('orientationchange', updateOrientation);
    };
  }, []);
  const visualViewportBaseHeightRef = useRef(0);
  const [visualViewportBottomInset, setVisualViewportBottomInset] = useState(0);
  useEffect(() => {
    if (!isTouchLayout || typeof window === 'undefined') {
      setVisualViewportBottomInset(0);
      return;
    }
    const viewport = window.visualViewport;
    const resetBaseHeight = () => {
      visualViewportBaseHeightRef.current = Math.max(
        window.innerHeight,
        (viewport?.height ?? 0) + (viewport?.offsetTop ?? 0)
      );
    };
    const updateKeyboardInset = () => {
      if (!viewport) {
        setVisualViewportBottomInset(0);
        return;
      }
      const visibleBottom = viewport.offsetTop + viewport.height;
      const baseHeight = Math.max(visualViewportBaseHeightRef.current, window.innerHeight);
      const inset = Math.max(0, Math.round(baseHeight - visibleBottom));
      setVisualViewportBottomInset(inset);
      document.documentElement.style.setProperty('--aglit-mobile-keyboard-inset', `${inset}px`);
    };
    resetBaseHeight();
    updateKeyboardInset();
    viewport?.addEventListener('resize', updateKeyboardInset);
    viewport?.addEventListener('scroll', updateKeyboardInset);
    window.addEventListener('orientationchange', resetBaseHeight);
    return () => {
      viewport?.removeEventListener('resize', updateKeyboardInset);
      viewport?.removeEventListener('scroll', updateKeyboardInset);
      window.removeEventListener('orientationchange', resetBaseHeight);
      document.documentElement.style.removeProperty('--aglit-mobile-keyboard-inset');
    };
  }, [isTouchLayout]);
  useEffect(() => {
    if (!isTouchLayout || !showTypePanel) {
      document.documentElement.style.removeProperty('--aglit-mobile-type-panel-height');
      return;
    }
    const panel = keyboardPanelRef.current;
    if (!panel) {
      return;
    }
    const updatePanelHeight = () => {
      document.documentElement.style.setProperty(
        '--aglit-mobile-type-panel-height',
        `${Math.ceil(panel.getBoundingClientRect().height)}px`
      );
    };
    updatePanelHeight();
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updatePanelHeight);
    observer?.observe(panel);
    return () => {
      observer?.disconnect();
      document.documentElement.style.removeProperty('--aglit-mobile-type-panel-height');
    };
  }, [isTouchLayout, showTypePanel]);
  const useHorizontalDockLayout =
    panelPlacement === 'dock-left' &&
    (isTouchLayout ? !isPhysicalLandscapeViewport : isFullscreenLike || isStreamRotated);
  // Manual stream rotation changes the viewer's visual orientation without
  // changing the device orientation. Keep the actions legible in that same
  // orientation on both touch and pointer layouts.
  const rotateDockItems = panelPlacement === 'dock-left' && isStreamRotated;
  const shouldPortalKeyboardPanelBelowStream =
    isTouchLayout &&
    !isPhysicalLandscapeViewport &&
    !isFullscreenLike &&
    !isStreamRotated &&
    !portalInlineKeyboardPanel &&
    keyboardPanelHost != null;
  const panelActionButtonClass = isTouchLayout
    ? 'min-w-0 rounded-md border border-white/25 bg-black px-2.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-zinc-900'
    : 'stream-window-control-button rounded px-2 py-1 text-xs';
  const keyboardKeyButtonClass = isTouchLayout
    ? 'min-w-0 rounded-md border border-white/25 bg-black px-2 py-1.5 text-xs font-semibold text-white shadow-sm active:bg-white active:text-black'
    : 'stream-window-control-button min-w-0 rounded px-1.5 py-1 text-[11px]';
  const typePanelInputClass = isTouchLayout
    ? 'min-w-0 flex-1 rounded border border-white/30 bg-black px-2 py-1 text-base leading-6 text-white outline-none placeholder:text-white/45 focus:border-white focus:ring-0'
    : 'aglit-accent-input min-w-0 flex-1 rounded border bg-black px-2 py-1 text-xs text-white outline-none';
  const dockedDesktopPanel = !isTouchLayout && panelPlacement === 'dock-left';
  const panelPositionClass =
    panelPlacement === 'dock-left' ? 'left-[calc(100%+0.5rem)] top-0' : 'right-0 top-11';
  const dockLeftTouchPanelWidthClass = 'w-[min(34rem,calc(100vw-4.75rem))]';
  const typePanelWidthClass =
    panelPlacement === 'dock-left' && isTouchLayout
      ? dockLeftTouchPanelWidthClass
      : isTouchLayout
        ? 'w-[min(28rem,calc(100vw-1.5rem))]'
        : 'w-[24rem]';

  useEffect(() => {
    if (!showTypePanel) {
      return;
    }
    const timer = window.setTimeout(() => {
      const input = typeInputRef.current;
      if (!input || document.activeElement === input) return;
      input.focus({ preventScroll: true });
      if (!isTouchLayout) {
        input.select();
      }
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [isTouchLayout, showTypePanel, typeInputRef]);

  const canUseAppPicker = Boolean(onOpenAppPicker);
  const isMobileBrowser =
    typeof navigator !== 'undefined' &&
    /(android|iphone|ipad|ipod|mobile|iemobile|blackberry|opera mini)/i.test(navigator.userAgent);
  const shouldShowStreamRotation =
    showDesktopActionControls &&
    isFullscreenLike &&
    Boolean(onToggleStreamRotation) &&
    (detectMobileEmbed() || isMobileBrowser) &&
    isTouchLayout &&
    !isPhysicalLandscapeViewport &&
    viewportWidth < 640;

  useEffect(() => {
    if ((!showDesktopActionControls || !textInputSupported) && showTypePanel) {
      setShowTypePanel(false);
    }
  }, [setShowTypePanel, showDesktopActionControls, showTypePanel, textInputSupported]);

  useEffect(() => {
    if (!isTouchLayout && pointerMode !== 'touch') {
      setPointerMode('touch');
    }
  }, [isTouchLayout, pointerMode, setPointerMode]);

  // Confirm left/right click switches with a short toast on touch layouts,
  // where the only other feedback is the button's pressed tint.
  useEffect(() => {
    if (previousPointerModeRef.current === pointerMode) return;
    previousPointerModeRef.current = pointerMode;
    if (!isTouchLayout) return;
    setModeToast(pointerMode === 'touch' ? 'Left click' : 'Right click');
    const timer = window.setTimeout(() => setModeToast(null), 1500);
    return () => window.clearTimeout(timer);
  }, [isTouchLayout, pointerMode]);

  // Fade the dock's scrolling edge so overflowing actions read as scrollable.
  useEffect(() => {
    const list = controlListRef.current;
    if (!list || !isTouchLayout) return;
    const sync = () => {
      const horizontal = list.scrollWidth - list.clientWidth > 1;
      const offset = horizontal ? list.scrollLeft : list.scrollTop;
      const max = horizontal ? list.scrollWidth - list.clientWidth : list.scrollHeight - list.clientHeight;
      const next = { start: max > 1 && offset > 1, end: max > 1 && offset < max - 1 };
      setControlListFade(current => current.start === next.start && current.end === next.end ? current : next);
    };
    sync();
    list.addEventListener('scroll', sync, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync);
    observer?.observe(list);
    if (list.firstElementChild) observer?.observe(list.firstElementChild);
    return () => {
      list.removeEventListener('scroll', sync);
      observer?.disconnect();
    };
  }, [isTouchLayout, useHorizontalDockLayout]);

  if (!showDesktopActionControls && !onToggleFullscreen) {
    return undefined;
  }

  if (
    !isInteractive &&
    !onToggleFramesVisible &&
    !canUseAppPicker &&
    !onOpenChat &&
    !onOpenTerminal &&
    !onToggleFullscreen &&
    !onToggleMicrophone &&
    !onToggleSpeaker &&
    !onCaptureScreenshot &&
    !onToggleAnnotation &&
    !onClearAnnotations &&
    !(deviceHardwareButtons && deviceHardwareButtons.length > 0)
  ) {
    return undefined;
  }

  const handlePasteIntoTypeInput = async () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) {
      return;
    }
    try {
      const value = await navigator.clipboard.readText();
      if (!value) {
        return;
      }
      setTypeInput(current => `${current}${value}`);
      setShowTypePanel(true);
    } catch {
      // Clipboard access can be denied in embedded webviews; ignore quietly.
    }
  };

  // One material button for every layout (the Console mock's viewer toolbar):
  // borderless on the translucent dock, a tinted active state, and a hover
  // tint for mouse users. Touch keeps its 44px target; pointer layouts use 40px.
  // Horizontal docks label every action under its icon; a side rail keeps icons only.
  const showActionLabels = useHorizontalDockLayout;
  const actionButtonClass = (isActive = false) => [
    `group flex ${isTouchLayout ? 'h-11' : 'h-10'} ${showActionLabels ? `${isTouchLayout ? 'min-w-11' : 'min-w-10'} w-auto px-1.5` : isTouchLayout ? 'w-11' : 'w-10'} [&_svg]:h-5 [&_svg]:w-5 shrink-0 select-none items-center justify-center rounded-xl text-white transition-colors duration-100`,
    'focus:outline-none focus-visible:ring-2 focus-visible:ring-white/80',
    isActive
      ? 'bg-white/25'
      : isTouchLayout ? 'bg-transparent active:bg-white/15' : 'bg-transparent hover:bg-white/10 active:bg-white/15',
  ].join(' ');
  const interactiveActionButtonClass = (isActive = false) =>
    `${actionButtonClass(isActive)} disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent`;
  const lastPointerActivationRef = useRef(0);
  const rootDockClass =
    panelPlacement === 'dock-left'
      ? 'relative flex h-full w-full min-w-0 justify-center'
      : 'relative min-w-0 pr-1';
  const stopControlEvent = (event: React.SyntheticEvent<HTMLElement>) => {
    event.stopPropagation();
  };

  const buildActionButtonHandlers = (action: () => void) => {
    const runAction = (event: React.SyntheticEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.stopPropagation();
      action();
    };
    const runDedupedAction = (event: React.SyntheticEvent<HTMLButtonElement>) => {
      if (Date.now() - lastPointerActivationRef.current < 250) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      lastPointerActivationRef.current = Date.now();
      runAction(event);
    };

    return {
      onPointerUp: (event: React.PointerEvent<HTMLButtonElement>) => {
        runDedupedAction(event);
      },
      onTouchEnd: (event: React.TouchEvent<HTMLButtonElement>) => {
        runDedupedAction(event);
      },
      onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
        if (Date.now() - lastPointerActivationRef.current < 750) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        runAction(event);
      },
    };
  };

  // Short visible names for the dock; the full name stays in each button's aria-label.
  const visibleActionLabels: Record<string, string> = { 'Native keyboard': 'Keyboard', Microphone: 'Mic', Collapse: 'Exit', Expand: 'Full screen' };
  const renderActionContent = (label: string, icon: React.ReactNode): React.ReactNode => (
    <span className={`flex items-center justify-center leading-none ${showActionLabels ? 'flex-col gap-0.5' : ''}`}>
      {showActionLabels ? null : <span className="sr-only">{label}</span>}
      <span className="flex h-5 w-5 shrink-0 items-center justify-center transition-transform group-hover:scale-105">
        {icon}
      </span>
      {showActionLabels ? (
        <span aria-hidden="true" className="whitespace-nowrap text-[10px] font-medium leading-[11px] opacity-90">
          {visibleActionLabels[label] ?? label}
        </span>
      ) : null}
    </span>
  );

  const actionItems: React.ReactNode[] = [];
  // Hairlines split the dock into input (view, pointer, keyboard, passwords, device
  // buttons), audio, and tools. Annotation adds its own divider.
  const actionGroupOf = (key: string) =>
    key === 'speaker' || key === 'microphone' ? 'audio'
      : ['terminal', 'app-picker', 'audit', 'chat'].includes(key) ? 'tools'
        : key.startsWith('chat-action-') ? 'chat-actions'
          : key === 'annotate' ? 'annotate' : 'input';
  let lastActionGroup: string | null = null;
  const pushAction = (key: string, node: React.ReactNode) => {
    const group = actionGroupOf(key);
    const startsGroup = lastActionGroup !== null && group !== lastActionGroup && group !== 'annotate';
    lastActionGroup = group;
    if (actionItems.length > 0 && startsGroup) {
      actionItems.push(
        <div key={`${key}-group`} aria-hidden="true"
          className={useHorizontalDockLayout ? 'mx-0.5 h-6 w-px shrink-0 bg-white/25' : 'my-0.5 h-px w-6 shrink-0 bg-white/25'} />
      );
    }
    actionItems.push(
      <div
        key={key}
        className={`flex ${isTouchLayout ? 'h-11' : 'h-10'} ${showActionLabels ? 'w-auto' : isTouchLayout ? 'w-11' : 'w-10'} shrink-0 items-center justify-center leading-none ${
          rotateDockItems ? 'rotate-90' : ''
        }`}
      >
        {node}
      </div>
    );
  };

  const showNativeBack = isFullscreenLike && isMobileNativeRuntimeView();
  // Portrait touch viewers (phone app and phone browser) leave through a floating
  // Back pill at the top left, so the dock holds only desktop actions.
  const floatFullscreenBack = isFullscreenLike && Boolean(onToggleFullscreen) && (
    consolidatedDesktopChrome || (isTouchLayout && !isPhysicalLandscapeViewport)
  );
  // Phone-sized viewers float Back and Annotate in a row just above the bottom dock,
  // within thumb reach; wider layouts keep them at the top corners.
  const phoneBottomActions = isPhoneSizedStreamViewport({ width: viewportWidth, height: viewportHeight }, detectMobileEmbed());
  const floatingPillPosition = phoneBottomActions
    ? { bottom: `calc(${PHONE_STREAM_SAFE_AREA_BOTTOM} + 3.75rem)` }
    : { top: 'calc(max(var(--aglit-native-safe-area-top, 0px), env(safe-area-inset-top, 0px)) + 0.5rem)' };
  // With a windowed chat expanded over the stream, the composer's New chat,
  // Collapse chats and Ask oncall live here, just left of full screen.
  if (streamChatActions && anyWindowedChatExpanded) {
    pushAction(
      'chat-action-new',
      <button
        type="button"
        {...buildActionButtonHandlers(() => { void openWindowedChat(); })}
        disabled={openingWindowedChat || !streamChatActions.employeeId?.trim()}
        aria-busy={openingWindowedChat || undefined}
        className={interactiveActionButtonClass()}
        title="New chat"
        aria-label="New chat"
        data-testid="stream-chat-action-new"
      >
        {renderActionContent('New chat', <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />)}
      </button>
    );
    pushAction(
      'chat-action-toggle',
      <button
        type="button"
        {...buildActionButtonHandlers(toggleWindowedChatBodies)}
        className={interactiveActionButtonClass()}
        title="Collapse chats"
        aria-label="Collapse chats"
        data-testid="stream-chat-action-toggle"
      >
        {renderActionContent('Collapse chats', <ChevronsDownUp className="h-4 w-4" aria-hidden="true" />)}
      </button>
    );
    if (streamChatActions.onAskOncall) {
      const askOncall = streamChatActions.onAskOncall;
      pushAction(
        'chat-action-oncall',
        <button
          type="button"
          {...buildActionButtonHandlers(askOncall)}
          disabled={streamChatActions.askingOncall}
          aria-busy={streamChatActions.askingOncall || undefined}
          className={interactiveActionButtonClass()}
          title={ASK_ONCALL_TITLE}
          aria-label="Ask oncall"
          data-testid="stream-chat-action-oncall"
        >
          {renderActionContent('Ask oncall', <Bot className="h-4 w-4" aria-hidden="true" />)}
        </button>
      );
    }
  }
  if (onToggleFullscreen && !floatFullscreenBack) {
    pushAction(
      'fullscreen',
      <button
        type="button"
        {...buildActionButtonHandlers(onToggleFullscreen)}
        className={actionButtonClass(isFullscreenLike)}
        title={showNativeBack ? 'Back' : isFullscreenLike ? 'Exit full screen' : 'Enter full screen'}
        aria-label={showNativeBack ? 'Back' : isFullscreenLike ? 'Exit full screen' : 'Enter full screen'}
      >
        {showNativeBack ? (
          <span className="flex flex-col items-center justify-center gap-0.5 leading-none">
            <ToolPillIcon src="/logo-icon.png" sizeClassName="h-6 w-6" />
            <span className="text-[10px]">Back</span>
          </span>
        ) : renderActionContent(
          isFullscreenLike ? 'Collapse' : 'Expand',
          isFullscreenLike ? (
            <Minimize className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Maximize className="h-4 w-4" aria-hidden="true" />
          )
        )}
      </button>
    );
  }
  if (shouldShowStreamRotation && onToggleStreamRotation) {
    pushAction(
      'rotate-stream',
      <button
        type="button"
        {...buildActionButtonHandlers(onToggleStreamRotation)}
        className={actionButtonClass(isStreamRotated)}
        title={isStreamRotated ? 'Restore stream orientation' : 'Rotate stream'}
        aria-label={isStreamRotated ? 'Restore stream orientation' : 'Rotate stream'}
        aria-pressed={isStreamRotated}
      >
        {renderActionContent('Rotate', <RotateCw className="h-4 w-4" aria-hidden="true" />)}
      </button>
    );
  }
  if (showDesktopActionControls && pointerInputSupported && isTouchLayout && !hidePointerMode) {
    pushAction(
      'pointer-mode',
      <button
        type="button"
        disabled={!isInteractive}
        {...buildActionButtonHandlers(() =>
          setPointerMode(value => (value === 'touch' ? 'trackpad' : 'touch'))
        )}
        className={interactiveActionButtonClass(pointerMode !== 'touch')}
        title={pointerMode === 'touch' ? 'Switch to right click' : 'Switch to left click'}
        aria-label={pointerMode === 'touch' ? 'Switch to right click' : 'Switch to left click'}
      >
        {renderActionContent(
          pointerMode === 'touch' ? 'Left' : 'Right',
          <span className="relative inline-flex h-4 w-4 items-center justify-center">
            <Mouse className="h-4 w-4" aria-hidden="true" />
            <span
              data-testid={`active-${pointerMode === 'touch' ? 'left' : 'right'}-click-indicator`}
              className={`absolute top-[2px] h-1.5 w-1.5 rounded-full bg-red-500 ring-1 ring-black ${
                pointerMode === 'touch' ? 'left-[2px]' : 'right-[2px]'
              }`}
              aria-hidden="true"
            />
          </span>
        )}
      </button>
    );
  }
  if (onCaptureScreenshot) {
    pushAction(
      'screenshot',
      <button
        type="button"
        {...buildActionButtonHandlers(onCaptureScreenshot)}
        disabled={!isInteractive}
        className={actionButtonClass()}
        title="Screenshot"
        aria-label="Screenshot"
      >
        {renderActionContent('Screenshot', <Camera className="h-4 w-4" aria-hidden="true" />)}
      </button>
    );
  }
  if (showDesktopActionControls && textInputSupported && !isPreview) {
    pushAction(
      'keyboard',
      <button
        type="button"
        disabled={!isInteractive}
        onClick={event => {
          event.stopPropagation();
          if (showTypePanel) {
            setShowAdvancedKeys(false);
            setShowTypePanel(false);
            return;
          }
          flushSync(() => {
            setShowAdvancedKeys(false);
            setShowTypePanel(true);
          });
          typeInputRef.current?.focus({ preventScroll: true });
          if (!isTouchLayout) typeInputRef.current?.select();
        }}
        className={interactiveActionButtonClass(showTypePanel)}
        title={phoneControls ? 'Keyboard' : t('liveStream.visualWindow.typeAndKeysTitle')}
        aria-label={phoneControls ? 'Keyboard' : t('liveStream.visualWindow.typeAndKeysTitle')}
      >
        {renderActionContent(
          'Type',
          <Keyboard className="h-4 w-4" aria-hidden="true" />
        )}
      </button>
    );
    if (isTouchLayout) {
      pushAction(
        'native-keyboard',
        <button
          type="button"
          disabled={!isInteractive}
          {...buildActionButtonHandlers(() => {
            setShowTypePanel(false);
            nativeKeyboardInputRef.current?.focus({ preventScroll: true });
          })}
          className={interactiveActionButtonClass()}
          title="Show native keyboard"
          aria-label="Show native keyboard"
        >
          {renderActionContent('Native keyboard', <b aria-hidden="true">T</b>)}
        </button>
      );
    }
  }
  if (showDesktopActionControls && textInputSupported && onFillPassword && !isPreview) {
    pushAction('passwords', <button type="button" disabled={!isInteractive}
      {...buildActionButtonHandlers(() => {
        setShowTypePanel(false);
        setPasswordStatus('');
        if (passwordInputRef.current) passwordInputRef.current.value = '';
        passwordAuthRef.current = readDesktopCredentialAuthFingerprint();
        flushSync(() => setShowPasswordPanel(value => !value));
        passwordInputRef.current?.focus({ preventScroll: true });
      })}
      className={interactiveActionButtonClass(showPasswordPanel)} title="Passwords" aria-label="Passwords"
      aria-expanded={showPasswordPanel}>
      {renderActionContent('Passwords', <LockKeyhole className="h-4 w-4" aria-hidden="true" />)}
    </button>);
  }
  for (const button of deviceHardwareButtons ?? []) {
    const icon =
      button.icon === 'home' ? (
        <Home className="h-4 w-4" aria-hidden="true" />
      ) : button.icon === 'back' ? (
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      ) : button.icon === 'power' ? (
        <Power className="h-4 w-4" aria-hidden="true" />
      ) : button.icon === 'volume-up' ? (
        <Volume2 className="h-4 w-4" aria-hidden="true" />
      ) : button.icon === 'volume-down' ? (
        <Volume className="h-4 w-4" aria-hidden="true" />
      ) : (
        <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          {button.icon === 'camera' ? <><rect x="3" y="6" width="18" height="14" rx="2"/><circle cx="12" cy="13" r="4"/><path d="M8 6l2-3h4l2 3"/></> :
            button.icon === 'play' ? <path d="M7 4l14 8-14 8z"/> :
            button.icon === 'pause' ? <><path d="M8 4v16M16 4v16"/></> :
            button.icon === 'stop' ? <rect x="5" y="5" width="14" height="14" rx="1"/> :
            button.icon === 'refresh' ? <><path d="M20 10a8 8 0 10-1 8M20 3v7h-7"/></> :
            button.icon === 'settings' ? <><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2"/></> :
            <><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></>}
        </svg>
      );
    pushAction(
      button.id,
      <button
        type="button"
        disabled={!isInteractive}
        {...buildActionButtonHandlers(() => onDeviceHardwareButton?.(button.id))}
        className={interactiveActionButtonClass()}
        title={button.label}
        aria-label={button.label}
      >
        {renderActionContent(button.label, icon)}
      </button>
    );
  }

  if (showDesktopActionControls && onToggleSpeaker && !isTouchLayout) {
    pushAction(
      'speaker',
      <button
        type="button"
        {...buildActionButtonHandlers(onToggleSpeaker)}
        className={actionButtonClass(speakerEnabled)}
        title={speakerError ?? (speakerEnabled ? 'Mute remote audio' : 'Play remote audio')}
        aria-pressed={speakerEnabled}
        aria-label={speakerEnabled ? 'Mute remote audio' : 'Play remote audio'}
      >
        {renderActionContent(
          'Speaker',
          <span className="relative inline-flex h-4 w-4 items-center justify-center">
            {speakerEnabled ? (
              <Volume2 className="h-4 w-4" aria-hidden="true" />
            ) : (
              <VolumeX className="h-4 w-4" aria-hidden="true" />
            )}
            {speakerError && (
              <span
                className="absolute -right-2 -top-1 text-sm font-bold leading-none text-red-500"
                role="img"
                aria-label={speakerError}
              >
                !
              </span>
            )}
          </span>
        )}
      </button>
    );
  }
  if (showDesktopActionControls && onToggleMicrophone && !isTouchLayout) {
    pushAction(
      'microphone',
      <button
        type="button"
        {...buildActionButtonHandlers(onToggleMicrophone)}
        className={actionButtonClass(microphoneEnabled)}
        title={microphoneEnabled ? 'Stop sharing microphone' : 'Share microphone'}
        aria-pressed={microphoneEnabled}
        aria-label={microphoneEnabled ? 'Stop sharing microphone' : 'Share microphone'}
      >
        {renderActionContent(
          'Microphone',
          microphoneEnabled ? (
            <Mic className="h-4 w-4" aria-hidden="true" />
          ) : (
            <MicOff className="h-4 w-4" aria-hidden="true" />
          )
        )}
      </button>
    );
  }
  if (showDesktopActionControls && onOpenTerminal && !isTouchLayout) {
    pushAction(
      'terminal',
      <button
        type="button"
        {...buildActionButtonHandlers(onOpenTerminal)}
        className={actionButtonClass()}
        title="Open terminal"
        aria-label="Open terminal"
      >
        {renderActionContent('Terminal', <Terminal className="h-4 w-4" aria-hidden="true" />)}
      </button>
    );
  }
  if (showDesktopActionControls && showAppPickerControl && !isPreview) {
    pushAction(
      'app-picker',
      <button
        type="button"
        disabled={!canUseAppPicker}
        {...buildActionButtonHandlers(() => {
          setShowTypePanel(false);
          onOpenAppPicker?.();
        })}
        className={interactiveActionButtonClass()}
        title="Select app to control"
        aria-label="Select app to control"
      >
        {renderActionContent('App', <AppWindow className="h-4 w-4" aria-hidden="true" />)}
      </button>
    );
  }
  if (showDesktopActionControls && onToggleFramesVisible) {
    pushAction(
      'audit',
      <button
        type="button"
        {...buildActionButtonHandlers(onToggleFramesVisible)}
        className={actionButtonClass(framesVisible)}
        title={
          framesVisible
            ? t('liveStream.windowHeader.hideFrames')
            : t('liveStream.windowHeader.showFrames')
        }
        aria-pressed={framesVisible}
        aria-label={
          framesVisible
            ? t('liveStream.windowHeader.hideFrames')
            : t('liveStream.windowHeader.showFrames')
        }
      >
        {renderActionContent('Audit', <History className="h-4 w-4" aria-hidden="true" />)}
      </button>
    );
  }
  if (showDesktopActionControls && onOpenChat) {
    pushAction(
      'chat',
      <button
        type="button"
        {...buildActionButtonHandlers(onOpenChat)}
        className={actionButtonClass()}
        title="Open chat"
        aria-label="Open chat"
      >
        {renderActionContent('Chat', <MessageCircle className="h-4 w-4" aria-hidden="true" />)}
      </button>
    );
  }

  const floatAnnotate = floatFullscreenBack && Boolean(onToggleAnnotation);
  if (!floatAnnotate && (onToggleAnnotation || onClearAnnotations)) {
    if (actionItems.length > 0) {
      actionItems.push(
        <div key="annotation-divider" role="separator" aria-label="Annotation actions"
          aria-orientation={useHorizontalDockLayout ? 'vertical' : 'horizontal'}
          className={useHorizontalDockLayout ? 'mx-1 h-7 w-px shrink-0 bg-white/25' : 'my-1 h-px w-7 shrink-0 bg-white/25'} />
      );
    }
    if (onToggleAnnotation) {
      pushAction('annotate', <button type="button"
        {...buildActionButtonHandlers(onToggleAnnotation)}
        className={actionButtonClass(annotationEnabled)}
        title="Annotate" aria-label="Annotate" aria-pressed={annotationEnabled}>
        {renderActionContent('Annotate', <Pencil className="h-4 w-4" aria-hidden="true" />)}
      </button>);
    }
    // Clear lives in the annotation banner on the stream while drawing is on.
  }

  if (actionItems.length === 0 && !floatFullscreenBack) {
    return undefined;
  }

  return (
    <div
      data-testid="webrtc-live-stream-header-controls"
      className={rootDockClass}
      onPointerDownCapture={stopControlEvent}
      onPointerMoveCapture={stopControlEvent}
      onPointerUpCapture={stopControlEvent}
      onMouseDownCapture={stopControlEvent}
      onMouseMoveCapture={stopControlEvent}
      onMouseUpCapture={stopControlEvent}
      onTouchStartCapture={stopControlEvent}
      onTouchMoveCapture={stopControlEvent}
      onTouchEndCapture={stopControlEvent}
      onWheelCapture={stopControlEvent}
    >
      <div
        ref={controlListRef}
        data-testid="webrtc-live-stream-header-control-list"
        style={isTouchLayout && (controlListFade.start || controlListFade.end) ? (() => {
          const direction = useHorizontalDockLayout ? '90deg' : '180deg';
          const mask = `linear-gradient(${direction}, ${controlListFade.start ? 'transparent 0, #000 28px' : '#000 0'}, ${controlListFade.end ? '#000 calc(100% - 28px), transparent 100%' : '#000 100%'})`;
          return { WebkitMaskImage: mask, maskImage: mask };
        })() : undefined}
        className={`flex min-w-0 items-center py-0.5 scrollbar-none ${
          useHorizontalDockLayout
            ? 'h-full w-full max-w-[calc(100vw-1rem)] flex-row overflow-x-auto px-1'
            : 'h-full w-full max-h-[calc(100vh-2rem)] flex-col overflow-y-auto'
        }`}
      >
        <div className={`m-auto flex shrink-0 items-center ${isTouchLayout ? 'gap-2' : 'gap-1'}`} style={{ flexDirection: 'inherit' }}>
          {actionItems}
        </div>
      </div>
      {floatFullscreenBack && onToggleFullscreen && createPortal(
        <button
          type="button"
          data-dock-action="true"
          {...buildActionButtonHandlers(onToggleFullscreen)}
          className="aglit-material-pill fixed z-[81] inline-flex h-10 items-center gap-1 rounded-full !bg-black/75 pl-2 pr-3.5 text-[13px] font-semibold text-white shadow-[0_2px_12px_rgba(0,0,0,0.55)] ring-1 ring-white/35 backdrop-blur-md [text-shadow:0_1px_2px_rgba(0,0,0,0.6)] hover:!bg-black/85"
          style={{
            ...floatingPillPosition,
            left: 'max(0.75rem, var(--aglit-native-safe-area-left, env(safe-area-inset-left, 0px)))',
          }}
          title="Back"
          aria-label="Back"
        >
          <ChevronLeft className="h-5 w-5" aria-hidden="true" />
          Back
        </button>,
        document.fullscreenElement ?? document.body
      )}
      {floatAnnotate && createPortal(
        <button
          type="button"
          data-dock-action="true"
          {...buildActionButtonHandlers(onToggleAnnotation!)}
          className={`aglit-material-pill fixed z-[81] inline-flex h-10 items-center gap-1.5 rounded-full pl-3 pr-3.5 text-[13px] font-semibold shadow-[0_2px_12px_rgba(0,0,0,0.55)] backdrop-blur-md ${annotationEnabled ? '!bg-white text-zinc-950 ring-1 ring-black/20' : '!bg-black/75 text-white ring-1 ring-white/35 [text-shadow:0_1px_2px_rgba(0,0,0,0.6)] hover:!bg-black/85'}`}
          style={{
            ...floatingPillPosition,
            right: 'max(0.75rem, var(--aglit-native-safe-area-right, env(safe-area-inset-right, 0px)))',
          }}
          title="Annotate"
          aria-label="Annotate"
          aria-pressed={annotationEnabled}
        >
          <Pencil className="h-4 w-4" aria-hidden="true" />
          Annotate
        </button>,
        document.fullscreenElement ?? document.body
      )}
      {modeToast && createPortal(
        <div role="status" aria-live="polite"
          className="aglit-material-pill pointer-events-none fixed z-[82] inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-semibold text-white"
          style={{
            top: 'calc(max(var(--aglit-native-safe-area-top, 0px), env(safe-area-inset-top, 0px)) + 0.5rem)',
            ...(floatAnnotate && !phoneBottomActions
              ? { left: '50%', transform: 'translateX(-50%)' }
              : { right: 'max(0.75rem, var(--aglit-native-safe-area-right, env(safe-area-inset-right, 0px)))' }),
          }}>
          <Mouse className="h-4 w-4" aria-hidden="true" />
          {modeToast}
        </div>,
        document.body
      )}
      {showPasswordPanel && onFillPassword && isInteractive && (
        <Dialog isOpen title="Passwords" showHeaderIcon={false} maxWidth="md"
          portalContainer={document.fullscreenElement ?? undefined}
          onClose={() => {
            if (passwordInputRef.current) passwordInputRef.current.value = '';
            passwordScopeRef.current += 1; setShowPasswordPanel(false);
          }}>
        <form className="text-[var(--aglit-color-text)]"
          onPointerDown={event => event.stopPropagation()}
          onKeyDown={event => event.stopPropagation()}
          onSubmit={async event => {
            event.preventDefault(); event.stopPropagation();
            if (document.hidden || passwordSendingRef.current || !passwordInputRef.current?.value) return;
            if (passwordAuthRef.current !== readDesktopCredentialAuthFingerprint()) {
              passwordInputRef.current.value = ''; setShowPasswordPanel(false); return;
            }
            let value = passwordInputRef.current.value;
            passwordInputRef.current.value = '';
            const scope = passwordScopeRef.current;
            passwordSendingRef.current = true;
            try {
              await onFillPassword(value);
              if (scope === passwordScopeRef.current) setShowPasswordPanel(false);
            } catch {
              if (scope === passwordScopeRef.current) setPasswordStatus('Password not sent. Reconnect the desktop, then try again.');
            } finally { value = ''; passwordSendingRef.current = false; }
          }}>
          <label htmlFor={passwordInputId} className="mb-2 block font-medium">Passwords</label>
          <p className="mb-3 text-sm text-white/75">Focus the password field on the remote desktop first. Use Password AutoFill or type a password below, then tap Fill remote field.</p>
          <input ref={passwordInputRef} id={passwordInputId} name="password" type="password"
            autoComplete="current-password" autoCapitalize="none" autoCorrect="off" spellCheck={false}
            maxLength={4096} required aria-label="Password" placeholder="Enter a password or use AutoFill" className="w-full rounded border border-white/40 bg-black px-3 py-2 text-base text-white" />
          {passwordStatus && <p role="status" className="mt-2 text-sm">{passwordStatus}</p>}
          <div className="mt-3 flex justify-end gap-3">
            <button type="button" className="rounded px-3 py-2" onClick={() => {
              if (passwordInputRef.current) passwordInputRef.current.value = '';
              passwordScopeRef.current += 1; setShowPasswordPanel(false);
            }}>Close</button>
            <button type="submit" className="rounded bg-white px-3 py-2 font-medium text-black">Fill remote field</button>
          </div>
        </form></Dialog>)}
      {isTouchLayout && textInputSupported ? (
        <textarea
          ref={nativeKeyboardInputRef}
          value={typeInput}
          onChange={event => setTypeInput(event.target.value)}
          onInput={event => {
            const nativeInput = event.nativeEvent as InputEvent;
            const isNativeReturn =
              isKeyboardCaptureEnterInputType(nativeInput.inputType) ||
              nativeInput.data === '\n' ||
              event.currentTarget.value.includes('\n');
            if (!isNativeReturn) {
              return;
            }
            if (typeInput.length > 0) {
              handleTypeSubmit();
            } else {
              handleReturnKeySubmit();
            }
          }}
          onKeyDown={event => {
            handleNativeKeyboardKeyDown(event);
            if (event.defaultPrevented) {
              return;
            }
            if (event.key === 'Enter') {
              event.preventDefault();
              if (typeInput.length > 0) {
                handleTypeSubmit();
              } else {
                handleReturnKeySubmit();
              }
            }
          }}
          aria-label="Native keyboard input"
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          inputMode="text"
          enterKeyHint="send"
          rows={1}
          className="pointer-events-none fixed left-0 top-0 h-px w-px border-0 bg-transparent p-0 text-base opacity-0 outline-none"
        />
      ) : null}
      {showDesktopActionControls && textInputSupported && showTypePanel
        ? (() => {
            // The full-screen dock is a blurred, scrolling bar, which would clip a fixed panel
            // inside it. Touch viewers lift the panel out so it stays visible above the dock.
            const portalTouchFullscreenPanel = isTouchLayout && isFullscreenLike &&
              !(isStreamRotated && !isPhysicalLandscapeViewport) && !portalInlineKeyboardPanel;
            const keyboardPanel = (
              <div
                ref={keyboardPanelRef}
                data-testid="webrtc-keyboard-panel"
                className={`stream-window-panel ${portalInlineKeyboardPanel || portalTouchFullscreenPanel ? 'z-[90]' : 'z-40'} rounded-2xl p-2 shadow-2xl ${
                  isTouchLayout
                    ? shouldPortalKeyboardPanelBelowStream
                      ? 'relative w-full rounded-none border-x-0 border-b-0'
                      : isStreamRotated && !isPhysicalLandscapeViewport
                        ? 'fixed left-1/2 top-1/2 w-[min(30rem,calc(100dvh-1.5rem))] -translate-x-1/2 -translate-y-1/2 rotate-90'
                        : 'fixed bottom-[max(0.5rem,var(--aglit-native-safe-area-bottom,env(safe-area-inset-bottom,0px)))] left-1/2 w-[min(30rem,calc(100vw-1.5rem))] -translate-x-1/2'
                    : dockedDesktopPanel
                      ? `fixed ${isFullscreenLike ? 'bottom-16' : 'bottom-2'} left-1/2 w-[min(24rem,calc(100vw-1.5rem))] -translate-x-1/2`
                      : `absolute ${panelPositionClass} ${typePanelWidthClass}`
                } ${isTouchLayout ? 'border-white/20 bg-black text-white' : ''}`}
                style={
                  shouldPortalKeyboardPanelBelowStream
                    ? {
                        paddingBottom:
                          'max(0.5rem, var(--aglit-native-safe-area-bottom, env(safe-area-inset-bottom, 0px)))',
                      }
                    : isTouchLayout && !(isStreamRotated && !isPhysicalLandscapeViewport)
                      ? {
                          bottom:
                            visualViewportBottomInset > 0
                              ? `${visualViewportBottomInset}px`
                              : phoneBottomActions && isFullscreenLike
                                // Above the bottom dock, and above the Back / Annotate row when it floats there.
                                ? `calc(${floatFullscreenBack ? '6.5rem' : '3.5rem'} + ${PHONE_STREAM_SAFE_AREA_BOTTOM})`
                                : isPhysicalLandscapeViewport
                                ? 'max(0.5rem, var(--aglit-native-safe-area-bottom, env(safe-area-inset-bottom, 0px)))'
                                : 'calc(3.5rem + max(var(--aglit-native-safe-area-bottom, 0px), env(safe-area-inset-bottom, 0px)))',
                        }
                      : undefined
                }
                onPointerDownCapture={stopControlEvent}
                onPointerMoveCapture={stopControlEvent}
                onPointerUpCapture={stopControlEvent}
                onMouseDownCapture={stopControlEvent}
                onMouseMoveCapture={stopControlEvent}
                onMouseUpCapture={stopControlEvent}
                onTouchStartCapture={stopControlEvent}
                onTouchMoveCapture={stopControlEvent}
                onTouchEndCapture={stopControlEvent}
                onWheelCapture={stopControlEvent}
              >
                {showTypePanel && showAdvancedKeys && !phoneControls ? (
                  <div className="mb-2">
                    <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-white/60">
                      Function keys
                    </div>
                    <div className="flex max-w-full gap-1 overflow-x-auto pb-1 scrollbar-none">
                      <button
                        onClick={() => handleFixedKey('escape')}
                        className={`${keyboardKeyButtonClass} shrink-0`}
                        title="Escape"
                      >
                        Esc
                      </button>
                      {FUNCTION_KEYS.map(fnKey => (
                        <button
                          key={fnKey}
                          onClick={() => handleFixedKey(fnKey.toLowerCase())}
                          className={`${keyboardKeyButtonClass} min-w-10 shrink-0`}
                          title={fnKey}
                        >
                          {fnKey}
                        </button>
                      ))}
                      <button
                        onClick={() => handleFixedKey('delete')}
                        className={`${keyboardKeyButtonClass} shrink-0`}
                        title="Delete"
                      >
                        Del
                      </button>
                    </div>
                  </div>
                ) : null}
                <div className="flex min-w-0 flex-wrap gap-2">
                  {pendingModifierLabel ? (
                    <span className="stream-window-panel inline-flex items-center rounded px-2 py-1 text-[11px]">
                      {pendingModifierLabel}+
                    </span>
                  ) : null}
                  <input
                    ref={typeInputRef}
                    value={typeInput}
                    onChange={event => setTypeInput(event.target.value)}
                    onKeyDown={event => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        if (typeInput.length > 0) {
                          handleTypeSubmit();
                        } else {
                          handleReturnKeySubmit();
                        }
                      }
                    }}
                    placeholder={
                      pendingModifierLabel
                        ? t('liveStream.visualWindow.typeWithModifierPlaceholder', {
                            modifier: pendingModifierLabel,
                          })
                        : t('liveStream.visualWindow.typeTextPlaceholder')
                    }
                    autoCapitalize="none"
                    autoCorrect="off"
                    autoComplete="off"
                    spellCheck={false}
                    inputMode="text"
                    enterKeyHint="send"
                    className={typePanelInputClass}
                  />
                  <button
                    onClick={() => {
                      const submittedValue = typeInputRef.current?.value || typeInput;
                      if (submittedValue.length > 0) {
                        handleTypeSubmit();
                      } else {
                        handleReturnKeySubmit();
                      }
                    }}
                    className={panelActionButtonClass}
                  >
                    {typeInput.length > 0 ? sendPreviewLabel : 'Return'}
                  </button>
                  {!phoneControls && (
                    <button
                      type="button"
                      onClick={() => setShowAdvancedKeys(value => !value)}
                      className={`${keyboardKeyButtonClass} inline-flex items-center justify-center`}
                      title={
                        showAdvancedKeys
                          ? 'Hide advanced keyboard controls'
                          : 'Show advanced keyboard controls'
                      }
                      aria-label={
                        showAdvancedKeys
                          ? 'Hide advanced keyboard controls'
                          : 'Show advanced keyboard controls'
                      }
                      aria-expanded={showAdvancedKeys}
                    >
                      <Keyboard className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                </div>
                {showTypePanel && showAdvancedKeys && !phoneControls ? (
                  <>
                    <div className="mt-2 grid grid-cols-2 gap-1">
                      <button
                        onClick={() => void handlePasteIntoTypeInput()}
                        className={panelActionButtonClass}
                        title="Paste from clipboard"
                      >
                        <Clipboard className="mx-auto h-3.5 w-3.5" />
                      </button>
                      <button onClick={handleReturnKeySubmit} className={panelActionButtonClass}>
                        Return
                      </button>
                    </div>
                    <div className="mt-2 grid grid-cols-3 gap-1">
                      <button
                        onClick={handleRemoteCopyShortcut}
                        className={panelActionButtonClass}
                        title="Copy from remote"
                        aria-label="Copy from remote"
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={handleRemotePasteShortcut}
                        className={panelActionButtonClass}
                        title="Paste to remote"
                        aria-label="Paste to remote"
                      >
                        <ClipboardPaste className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={handleRemoteControlCopyShortcut}
                        className={panelActionButtonClass}
                        title="Ctrl+C"
                        aria-label="Ctrl+C"
                      >
                        Ctrl+C
                      </button>
                    </div>
                    <div className="mt-2 grid grid-cols-6 gap-1">
                      {modifierPanelRows.map(item => (
                        <button
                          key={item.key}
                          onClick={() => handleFixedKey(item.key)}
                          className={`${keyboardKeyButtonClass} overflow-hidden text-ellipsis whitespace-nowrap ${
                            pendingModifier === item.key ? 'border-white bg-white text-black' : ''
                          }`}
                          title={item.key}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                    <div className="mt-2 grid grid-cols-5 gap-1">
                      {EDITING_KEYS.map(([key, label]) => (
                        <button
                          key={key}
                          onClick={() => handleFixedKey(key)}
                          className={keyboardKeyButtonClass}
                          title={key}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <div className="mt-2 grid grid-cols-3 gap-1">
                      {NAVIGATION_KEYS.map(([key, label]) => (
                        <button
                          key={key}
                          onClick={() => handleFixedKey(key)}
                          className={`${keyboardKeyButtonClass} overflow-hidden text-ellipsis whitespace-nowrap`}
                          title={key}
                        >
                          {label}
                        </button>
                      ))}
                      {isWindowsLike ? (
                        <button
                          onClick={() => handlePlatformShortcut('secure-attention')}
                          className={`${keyboardKeyButtonClass} col-span-3 overflow-hidden text-ellipsis whitespace-nowrap`}
                        >
                          Ctrl+Alt+Del
                        </button>
                      ) : null}
                    </div>
                  </>
                ) : null}
              </div>
            );
            return portalTouchFullscreenPanel && typeof document !== 'undefined'
              ? createPortal(keyboardPanel, document.fullscreenElement ?? document.body)
              : (dockedDesktopPanel || portalInlineKeyboardPanel) && typeof document !== 'undefined'
              ? createPortal(keyboardPanel, document.body)
              : shouldPortalKeyboardPanelBelowStream && keyboardPanelHost
                ? createPortal(keyboardPanel, keyboardPanelHost)
                : keyboardPanel;
          })()
        : null}
    </div>
  );
}
