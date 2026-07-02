/// <reference types="jest" />
import { fireEvent, render, screen } from '@testing-library/react';

import { WebRtcLiveStreamHeaderControls } from './WebRtcLiveStreamHeaderControls';

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({
    t: (key: string) => key,
  }),
}));

jest.mock('./webRtcLiveStreamShared', () => ({
  FUNCTION_KEYS: ['F1', 'F2'],
}));

const renderControls = (overrides: Partial<Parameters<typeof WebRtcLiveStreamHeaderControls>[0]> = {}) => {
  const props: Parameters<typeof WebRtcLiveStreamHeaderControls>[0] = {
    handleFixedKey: jest.fn(),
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

  render(<WebRtcLiveStreamHeaderControls {...props} />);
  return props;
};

describe('WebRtcLiveStreamHeaderControls', () => {
  it('disables input controls until the WebRTC interaction channel is ready', () => {
    const setShowTypePanel = jest.fn();
    renderControls({
      isInteractive: false,
      onOpenAppPicker: jest.fn(),
      setShowTypePanel,
    });

    const keyboardButton = screen.getByRole('button', {
      name: 'liveStream.visualWindow.typeAndKeysTitle',
    });
    const appButton = screen.getByRole('button', { name: 'Select app to control' });

    expect((keyboardButton as HTMLButtonElement).disabled).toBe(true);
    expect((appButton as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(keyboardButton);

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

    fireEvent.click(screen.getByRole('button', { name: 'Copy from remote' }));
    fireEvent.click(screen.getByRole('button', { name: 'Paste to remote' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ctrl+C' }));

    expect(handleRemoteCopyShortcut).toHaveBeenCalledTimes(1);
    expect(handleRemotePasteShortcut).toHaveBeenCalledTimes(1);
    expect(handleRemoteControlCopyShortcut).toHaveBeenCalledTimes(1);
  });
});
