import { useCallback } from 'react';

import { requestOpenActiveSessionMiniChats } from '../multi-chat/openActiveSessionMiniChats';

type RemoteUiEventData = {
  streamId?: string;
  webrtcSessionId?: string;
  [key: string]: string | number | boolean | null | undefined;
};

type RemoteUiBridgeEvent = {
  type: string;
  data?: RemoteUiEventData;
  streamId?: string;
  webrtcSessionId?: string;
};

export const useRemoteUiBridgeEvents = (_params?: { readonly enabled?: boolean }) => {
  const handleRemoteUiBridgeEvent = useCallback(
    (event: RemoteUiBridgeEvent, trackedSessionId: string): void => {
      if (event.type === 'remote_camera_request') {
        console.log(
          '[ChatController] 📷 Received remote_camera_request event:',
          event,
          'trackedSessionId:',
          trackedSessionId
        );
        const eventData = event.data ?? event;
        if (eventData?.streamId) {
          console.log(
            '[ChatController] 📷 Dispatching remote_camera_request to session:',
            trackedSessionId,
            'data:',
            eventData
          );
          window.dispatchEvent(
            new CustomEvent(`aglit-session-event-${trackedSessionId}`, {
              detail: {
                type: 'remote_camera_request',
                data: eventData,
              },
            })
          );
          window.dispatchEvent(
            new CustomEvent('aglit-remote-camera-request', {
              detail: {
                type: 'remote_camera_request',
                data: eventData,
                sessionId: trackedSessionId,
              },
            })
          );
          console.log('[ChatController] 📷 Events dispatched successfully');
        }
      }

      if (event.type === 'remote_desktop_webrtc_request') {
        const eventData = event.data ?? event;
        if (eventData?.webrtcSessionId && eventData?.streamId) {
          window.dispatchEvent(
            new CustomEvent(`aglit-session-event-${trackedSessionId}`, {
              detail: {
                type: 'remote_desktop_webrtc_request',
                data: eventData,
              },
            })
          );
          window.dispatchEvent(
            new CustomEvent('aglit-remote-desktop-webrtc-request', {
              detail: {
                type: 'remote_desktop_webrtc_request',
                data: eventData,
                sessionId: trackedSessionId,
              },
            })
          );
        }
      }

      if (event.type === 'live_stream_expand') {
        const eventData = event.data ?? event;
        window.dispatchEvent(
          new CustomEvent(`aglit-session-event-${trackedSessionId}`, {
            detail: {
              type: 'live_stream_expand',
              streamId: eventData.streamId,
              sessionId: trackedSessionId,
            },
          })
        );
      }

      if (event.type === 'live_stream_collapse') {
        const eventData = event.data ?? event;
        window.dispatchEvent(
          new CustomEvent(`aglit-session-event-${trackedSessionId}`, {
            detail: {
              type: 'live_stream_collapse',
              streamId: eventData.streamId || null,
              sessionId: trackedSessionId,
            },
          })
        );
      }

      if (event.type === 'open_active_sessions_as_mini_chats') {
        requestOpenActiveSessionMiniChats();
      }
    },
    []
  );

  return { handleRemoteUiBridgeEvent };
};
