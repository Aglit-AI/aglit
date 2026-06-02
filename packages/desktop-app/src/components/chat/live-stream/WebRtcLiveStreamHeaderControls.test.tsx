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
    const setPointerMode = jest.fn();
    const handleSearchShortcut = jest.fn();
    const setShowTypePanel = jest.fn();
    renderControls({
      isInteractive: false,
      onOpenAppPicker: jest.fn(),
      setPointerMode,
      handleSearchShortcut,
      setShowTypePanel,
    });

    const leftButton = screen.getByRole('button', { name: 'Switch to right click' });
    const searchButton = screen.getByRole('button', { name: 'Open apps or search' });
    const keyboardButton = screen.getByRole('button', {
      name: 'liveStream.visualWindow.typeAndKeysTitle',
    });
    const appButton = screen.getByRole('button', { name: 'Select app to control' });

    expect((leftButton as HTMLButtonElement).disabled).toBe(true);
    expect((searchButton as HTMLButtonElement).disabled).toBe(true);
    expect((keyboardButton as HTMLButtonElement).disabled).toBe(true);
    expect((appButton as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(leftButton);
    fireEvent.click(searchButton);
    fireEvent.click(keyboardButton);

    expect(setPointerMode).not.toHaveBeenCalled();
    expect(handleSearchShortcut).not.toHaveBeenCalled();
    expect(setShowTypePanel).not.toHaveBeenCalled();
  });
});
