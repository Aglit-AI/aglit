import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it, jest } from '@jest/globals';

import { VoiceSessionStatus } from './VoiceSessionStatus';

describe('VoiceSessionStatus', () => {
  it('reports transport progress and keeps Stop available through each phase', async () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    const onStop = jest.fn();
    try {
      for (const [recordingState, isTTSPlaying, text] of [
        ['idle', false, 'Connecting voice…'],
        ['recording', false, 'Listening'],
        ['processing', false, 'Thinking'],
        ['recording', true, 'Speaking'],
      ] as const) {
        await act(async () =>
          root.render(
            <VoiceSessionStatus
              state={{ recordingState, isTTSPlaying, voiceError: null }}
              onStop={onStop}
            />
          )
        );
        expect(host.querySelector('[role="status"]')?.textContent).toContain(text);
        await act(async () => host.querySelector('button')?.click());
      }
      expect(onStop).toHaveBeenCalledTimes(4);
      await act(async () =>
        root.render(
          <VoiceSessionStatus
            state={{
              recordingState: 'recording',
              isTTSPlaying: true,
              voiceError: 'delivery_failed',
            }}
            onStop={onStop}
          />
        )
      );
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('Voice interrupted');
      expect(host.textContent).not.toContain('Speaking');
      expect(host.textContent).not.toContain('delivery_failed');
      await act(async () => host.querySelector('button')?.click());
      expect(onStop).toHaveBeenCalledTimes(5);
    } finally {
      await act(async () => root.unmount());
    }
  });
});
