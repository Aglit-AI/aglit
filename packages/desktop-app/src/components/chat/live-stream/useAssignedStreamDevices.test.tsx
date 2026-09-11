import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { act, renderHook, waitFor } from '@testing-library/react';

import { getRuntimeAPI } from '../../../api/runtime-api';
import { useParticipantDesktopSelectionStore } from '../../../stores/participantDesktopSelectionStore';
import { useAssignedStreamDevices } from './useAssignedStreamDevices';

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
