/** @jest-environment jsdom */
/// <reference types="jest" />
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';

import { WebRtcLiveStreamHeaderControls } from './WebRtcLiveStreamHeaderControls';

jest.mock(
  '@/i18n',
  () => ({
    useTypedTranslation: () => ({
      t: (key: string) => key,
    }),
  }),
  { virtual: true }
);

jest.mock('./webRtcLiveStreamShared', () => ({
  EDITING_KEYS: [],
  FUNCTION_KEYS: ['F1', 'F2'],
  NAVIGATION_KEYS: [],
  isKeyboardCaptureEnterInputType: (inputType: string) =>
    inputType === 'insertLineBreak' || inputType === 'insertParagraph',
}));

const renderControls = (
  overrides: Partial<Parameters<typeof WebRtcLiveStreamHeaderControls>[0]> = {}
) => {
  const props: Parameters<typeof WebRtcLiveStreamHeaderControls>[0] = {
    handleFixedKey: jest.fn(),
    handleNativeKeyboardKeyDown: jest.fn(),
    handlePlatformShortcut: jest.fn(),
    handleRemoteControlCopyShortcut: jest.fn(),
    handleRemoteCopyShortcut: jest.fn(),
    handleRemotePasteShortcut: jest.fn(),
    handleReturnKeySubmit: jest.fn(),
    handleSearchShortcut: jest.fn(),
    handleTypeSubmit: jest.fn(),
    isInteractive: true,
    isPreview: false,
    modifierPanelRows: [],
    pendingModifier: null,
    pendingModifierLabel: null,
    pointerMode: 'touch',
    sendPreviewLabel: 'Send',
    setPointerMode: jest.fn(),
    setShowTypePanel: jest.fn(),
    setTypeInput: jest.fn(),
    showTypePanel: false,
    typeInput: '',
    typeInputRef: { current: null },
    ...overrides,
  };

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push({ container, root });
  flushSync(() => {
    root.render(createElement(WebRtcLiveStreamHeaderControls, props));
  });
  return { container, props };
};

const roots: Array<{ container: HTMLDivElement; root: Root }> = [];

const getByTestId = (testId: string): HTMLElement => {
  const element = document.querySelector(`[data-testid="${testId}"]`);
  if (!(element instanceof HTMLElement)) {
    throw new Error(`Unable to find element with data-testid="${testId}"`);
  }
  return element;
};

const getButtonByName = (name: string): HTMLButtonElement => {
  const button = Array.from(document.querySelectorAll('button')).find(candidate => {
    const label = candidate.getAttribute('aria-label') ?? candidate.getAttribute('title') ?? '';
    return label === name || candidate.textContent?.trim() === name;
  });
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error(`Unable to find button named "${name}"`);
  }
  return button;
};

describe('WebRtcLiveStreamHeaderControls', () => {
  afterEach(() => {
    for (const { container, root } of roots.splice(0)) {
      flushSync(() => root.unmount());
      container.remove();
    }
  });

  it('renders the fullscreen action even when the other desktop actions are hidden', () => {
    const onToggleFullscreen = jest.fn();
    renderControls({
      isInteractive: false,
      onToggleFullscreen,
      showDesktopActionControls: false,
    });

    getButtonByName('Enter full screen').click();

    expect(onToggleFullscreen).toHaveBeenCalledTimes(1);
  });

  it('keeps dock actions in a bounded vertical scroll rail', () => {
    renderControls({
      panelPlacement: 'dock-left',
      onOpenChat: jest.fn(),
      onOpenTerminal: jest.fn(),
      onToggleFullscreen: jest.fn(),
    });

    const controls = getByTestId('webrtc-live-stream-header-controls');
    const actionList = getByTestId('webrtc-live-stream-header-control-list');

    expect(controls.className).toContain('w-full');
    expect(actionList.className).toContain('flex-col');
    expect(actionList.className).toContain('max-h-[calc(100vh-2rem)]');
    expect(actionList.className).toContain('overflow-y-auto');
  });

  it('offers manual stream rotation on a compact portrait touch viewport', () => {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148',
    });
    Object.defineProperty(navigator, 'maxTouchPoints', {
      configurable: true,
      value: 1,
    });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    const onToggleStreamRotation = jest.fn();
    renderControls({
      isFullscreenLike: true,
      onToggleFullscreen: jest.fn(),
      onToggleStreamRotation,
    });

    getButtonByName('Rotate stream').click();

    expect(onToggleStreamRotation).toHaveBeenCalledTimes(1);
  });

  it('hides manual stream rotation on a large fullscreen touch viewport', () => {
    Object.defineProperty(navigator, 'maxTouchPoints', {
      configurable: true,
      value: 1,
    });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 1366 });

    renderControls({
      isFullscreenLike: true,
      onToggleFullscreen: jest.fn(),
      onToggleStreamRotation: jest.fn(),
    });

    expect(document.querySelector('button[aria-label="Rotate stream"]')).toBeNull();
  });

  it('hides manual stream rotation on a keyboard and pointer desktop', () => {
    Object.defineProperty(navigator, 'maxTouchPoints', {
      configurable: true,
      value: 0,
    });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });

    renderControls({
      isFullscreenLike: true,
      onToggleFullscreen: jest.fn(),
      onToggleStreamRotation: jest.fn(),
    });

    expect(document.querySelector('button[aria-label="Rotate stream"]')).toBeNull();
  });

  it('hides manual stream rotation on a compact touch-capable desktop browser', () => {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    });
    Object.defineProperty(navigator, 'maxTouchPoints', {
      configurable: true,
      value: 1,
    });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 500 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });

    renderControls({
      isFullscreenLike: true,
      onToggleFullscreen: jest.fn(),
      onToggleStreamRotation: jest.fn(),
    });

    expect(document.querySelector('button[aria-label="Rotate stream"]')).toBeNull();
  });

  it('disables input controls until the WebRTC interaction channel is ready', () => {
    const setShowTypePanel = jest.fn();
    renderControls({
      isInteractive: false,
      onOpenAppPicker: jest.fn(),
      setShowTypePanel,
    });

    const keyboardButton = getButtonByName('liveStream.visualWindow.typeAndKeysTitle');
    const appButton = getButtonByName('Select app to control');

    expect((keyboardButton as HTMLButtonElement).disabled).toBe(true);
    expect((appButton as HTMLButtonElement).disabled).toBe(false);

    keyboardButton.click();

    expect(setShowTypePanel).not.toHaveBeenCalled();
  });

  it('runs remote clipboard actions from the keyboard panel', () => {
    const handleRemoteCopyShortcut = jest.fn();
    const handleRemotePasteShortcut = jest.fn();
    const handleRemoteControlCopyShortcut = jest.fn();
    renderControls({
      handleRemoteControlCopyShortcut,
      handleRemoteCopyShortcut,
      handleRemotePasteShortcut,
      showTypePanel: true,
    });

    flushSync(() => {
      getButtonByName('Show advanced keyboard controls').click();
    });
    getButtonByName('Copy from remote').click();
    getButtonByName('Paste to remote').click();
    getButtonByName('Ctrl+C').click();

    expect(handleRemoteCopyShortcut).toHaveBeenCalledTimes(1);
    expect(handleRemotePasteShortcut).toHaveBeenCalledTimes(1);
    expect(handleRemoteControlCopyShortcut).toHaveBeenCalledTimes(1);
  });

  it('separates the touch type panel from the native OS keyboard action', () => {
    Object.defineProperty(navigator, 'maxTouchPoints', {
      configurable: true,
      value: 1,
    });
    const setShowTypePanel = jest.fn();
    renderControls({ setShowTypePanel });

    const nativeInput = getByTestId('webrtc-live-stream-header-controls').querySelector(
      'textarea[aria-label="Native keyboard input"]'
    ) as HTMLTextAreaElement;
    const focusSpy = jest.spyOn(nativeInput, 'focus');

    flushSync(() => {
      getButtonByName('liveStream.visualWindow.typeAndKeysTitle').click();
    });

    expect(setShowTypePanel).toHaveBeenCalledWith(true);
    expect(focusSpy).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="webrtc-quick-type-panel"]')).toBeNull();
    expect(document.body.textContent).not.toContain('F1');

    flushSync(() => {
      getButtonByName('Show native keyboard').click();
    });

    expect(setShowTypePanel).toHaveBeenCalledWith(false);
    expect(focusSpy).toHaveBeenCalledTimes(1);
  });

  it('submits the visible DOM value when native automation has not updated React state', () => {
    Object.defineProperty(navigator, 'maxTouchPoints', {
      configurable: true,
      value: 1,
    });
    const handleTypeSubmit = jest.fn();
    const handleReturnKeySubmit = jest.fn();
    renderControls({
      handleReturnKeySubmit,
      handleTypeSubmit,
      showTypePanel: true,
      typeInput: '',
    });

    const input = document.querySelector(
      '[data-testid="webrtc-keyboard-panel"] input[placeholder="liveStream.visualWindow.typeTextPlaceholder"]'
    ) as HTMLInputElement;
    expect(input).toBeInstanceOf(HTMLInputElement);
    input.value = 'atomic secure input';

    getButtonByName('Return').click();

    expect(handleTypeSubmit).toHaveBeenCalledTimes(1);
    expect(handleReturnKeySubmit).not.toHaveBeenCalled();
  });

  it('forwards iOS native Return from the hidden touch keyboard control', () => {
    Object.defineProperty(navigator, 'maxTouchPoints', {
      configurable: true,
      value: 1,
    });
    const handleReturnKeySubmit = jest.fn();
    renderControls({ handleReturnKeySubmit, typeInput: '' });

    const nativeInput = document.querySelector(
      'textarea[aria-label="Native keyboard input"]'
    ) as HTMLTextAreaElement;
    expect(nativeInput).toBeInstanceOf(HTMLTextAreaElement);

    nativeInput.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        inputType: 'insertParagraph',
      })
    );

    expect(handleReturnKeySubmit).toHaveBeenCalledTimes(1);
  });

  it('renders phone hardware actions without Face ID or right-click', () => {
    const onCaptureScreenshot = jest.fn();
    const onDeviceHardwareButton = jest.fn();
    renderControls({
      hidePointerMode: true,
      onCaptureScreenshot,
      onDeviceHardwareButton,
      deviceHardwareButtons: [
        { id: 'home', label: 'Home' },
        { id: 'lock', label: 'Lock' },
        { id: 'volume-up', label: 'Volume up' },
        { id: 'volume-down', label: 'Volume down' },
      ],
    });

    getButtonByName('Screenshot').click();
    getButtonByName('Home').click();
    getButtonByName('Lock').click();
    getButtonByName('Volume up').click();
    getButtonByName('Volume down').click();

    expect(onCaptureScreenshot).toHaveBeenCalledTimes(1);
    expect(onDeviceHardwareButton.mock.calls.map(call => call[0])).toEqual([
      'home',
      'lock',
      'volume-up',
      'volume-down',
    ]);
    expect(document.body.textContent).not.toMatch(/face id/i);
    expect(document.querySelector('button[aria-label="Switch to right click"]')).toBeNull();
    expect(document.querySelector('button[aria-label="Face ID"]')).toBeNull();
  });

  it('forwards iOS Return when WebKit reports it as inserted newline text', () => {
    Object.defineProperty(navigator, 'maxTouchPoints', {
      configurable: true,
      value: 1,
    });
    const handleReturnKeySubmit = jest.fn();
    renderControls({ handleReturnKeySubmit, typeInput: '' });

    const nativeInput = document.querySelector(
      'textarea[aria-label="Native keyboard input"]'
    ) as HTMLTextAreaElement;
    nativeInput.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        data: '\n',
        inputType: 'insertText',
      })
    );

    expect(handleReturnKeySubmit).toHaveBeenCalledTimes(1);
  });
});
