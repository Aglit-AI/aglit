import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';

import { getRuntimeAPI } from '../../../api/runtime-api';
import { useParticipantDesktopSelectionStore } from '../../../stores/participantDesktopSelectionStore';
import { AssignedStreamDeviceSelector, useAssignedStreamDevices } from './useAssignedStreamDevices';

jest.mock('../../../api/runtime-api', () => ({
  getRuntimeAPI: jest.fn(),
}));

const participant = (deviceId: string) => ({
  deviceId,
  agentId: `${deviceId}-agent`,
  sessionId: `${deviceId}-chat`,
  displayName: deviceId,
  desktopLabel: `${deviceId} desktop`,
  thumbnailUri: `/thumbnails/${deviceId}`,
});
const scope = {
  enabled: true,
  deviceId: 'mike',
  agentId: 'mike-agent',
  sessionId: 'original-manager-chat',
  workspaceId: 'workspace',
};

afterEach(() => {
  useParticipantDesktopSelectionStore.setState({ selections: {} });
});

describe('participant desktop selection', () => {
  it('starts on the tool-resolved phone, allows switching, and resets on a new stream target', async () => {
    const requestEndpoint = jest.fn(async () => ({
      devices: [
        { deviceId: 'mike', kind: 'laptop', capabilities: ['screen_view'] },
        { deviceId: 'phone', kind: 'phone', capabilities: ['screen_view'] },
        { deviceId: 'second-phone', kind: 'phone', capabilities: ['screen_view'] },
      ],
      participants: [participant('mike')],
    }));
    jest
      .mocked(getRuntimeAPI)
      .mockReturnValue({ requestEndpoint } as unknown as ReturnType<typeof getRuntimeAPI>);
    const { result, rerender, unmount } = renderHook(
      ({ initialDeviceId }) => useAssignedStreamDevices({ ...scope, initialDeviceId }),
      { initialProps: { initialDeviceId: 'phone' } }
    );
    try {
      expect(result.current.selectedId).toBe('phone');
      await waitFor(() => expect(result.current.selected?.deviceId).toBe('phone'));
      act(() => result.current.setSelectedId('mike'));
      expect(result.current.selected?.deviceId).toBe('mike');
      act(() => result.current.setSelectedId('phone'));
      act(() => result.current.selectParticipant('mike'));
      expect(result.current.selectedId).toBeNull();
      expect(result.current.selected?.deviceId).toBe('mike');
      rerender({ initialDeviceId: 'second-phone' });
      expect(result.current.selectedId).toBe('second-phone');
      expect(result.current.selected).toBeNull();
      await waitFor(() => expect(result.current.selected?.deviceId).toBe('second-phone'));
    } finally {
      unmount();
    }
  });

  it('defaults to the chat owner and preserves an explicit employee selection', async () => {
    const requestEndpoint = jest.fn(async () => ({
      devices: [],
      participants: [participant('mike'), participant('miki'), participant('agle')],
    }));
    jest
      .mocked(getRuntimeAPI)
      .mockReturnValue({ requestEndpoint } as unknown as ReturnType<typeof getRuntimeAPI>);
    const { result, unmount } = renderHook(() => useAssignedStreamDevices(scope));
    try {
      await waitFor(() => expect(result.current.selectedParticipant?.deviceId).toBe('mike'));
      act(() => result.current.selectParticipant('miki'));
      expect(result.current.selectedParticipant?.deviceId).toBe('miki');
    } finally {
      unmount();
    }
  });

  it('never substitutes another employee when the owner is absent', async () => {
    const requestEndpoint = jest.fn(async () => ({
      devices: [],
      participants: [participant('miki'), participant('agle')],
    }));
    jest
      .mocked(getRuntimeAPI)
      .mockReturnValue({ requestEndpoint } as unknown as ReturnType<typeof getRuntimeAPI>);
    const { result, unmount } = renderHook(() => useAssignedStreamDevices(scope));
    try {
      await waitFor(() => expect(result.current.participants).toHaveLength(2));
      expect(result.current.selectedParticipant).toBeNull();
    } finally {
      unmount();
    }
  });
});

describe('AssignedStreamDeviceSelector', () => {
  it('replaces an unavailable registered-device icon with the built-in fallback', () => {
    const { container, getAllByTestId } = render(
      <AssignedStreamDeviceSelector
        devices={[
          {
            deviceId: 'screen-1',
            displayName: 'Screen one',
            kind: 'laptop',
            platform: 'other',
            icon: '/missing-device-icon.png',
            availability: 'online',
            capabilities: ['screen_view'],
          },
          {
            deviceId: 'screen-2',
            displayName: 'Screen two',
            kind: 'laptop',
            platform: 'other',
            availability: 'online',
            capabilities: ['screen_view'],
          },
        ]}
        selectedId="screen-1"
        onSelect={jest.fn()}
        error={null}
      />
    );

    fireEvent.error(container.querySelector('img')!);
    expect(getAllByTestId('assigned-device-icon-fallback')).toHaveLength(1);
  });
});
