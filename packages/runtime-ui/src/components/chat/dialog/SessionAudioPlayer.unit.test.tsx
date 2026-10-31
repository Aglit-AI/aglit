import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { SessionAudioPlayer } from './SessionAudioPlayer';
import { publishChatStreamEvent, useChatStreamEventSubscription } from './chatStreamEventBusStore';
import { useSessionAudioPlayback } from './useSessionAudioPlayback';

jest.mock('../../shared/SecureMedia', () => {
  const React = require('react');
  return {
    SecureAudio: React.forwardRef(({ onSignedUrlReady, ...props }: any, ref: any) => {
      React.useEffect(() => { onSignedUrlReady?.(props.src); }, [props.src]);
      return <audio ref={ref} {...props} data-testid="audio" />;
    }),
  };
});

function Harness({ sessionId = 'chat', enabled = true }) {
  const { audioPlayback, handleAudioPlaybackEvent, dismissAudioPlayback } = useSessionAudioPlayback({ sessionId, enabled });
  useChatStreamEventSubscription(({ event, sessionId }) => handleAudioPlaybackEvent(event, sessionId));
  return audioPlayback ? <SessionAudioPlayer playback={audioPlayback} onDismiss={dismissAudioPlayback} /> : null;
}

const request = (playbackId: string) => ({
  type: 'play_media', mediaType: 'audio', playbackId,
  title: 'New song.wav', sessionAssetUri: '/session-assets/joe/chat/artifacts/song.wav',
});

describe('live session audio playback', () => {
  let play: jest.SpyInstance;
  let pause: jest.SpyInstance;
  beforeEach(() => {
    play = jest.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    pause = jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  });
  afterEach(() => { cleanup(); jest.restoreAllMocks(); });

  it('plays a fresh request automatically, deduplicates delivery, and plays a new edit', async () => {
    render(<Harness />);
    act(() => publishChatStreamEvent('chat', request('generated')));
    await waitFor(() => expect(play).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('region', { name: 'Audio playback' })).toBeTruthy();
    act(() => publishChatStreamEvent('chat', request('generated')));
    await act(async () => {});
    expect(play).toHaveBeenCalledTimes(1);
    act(() => publishChatStreamEvent('chat', request('edited')));
    await waitFor(() => expect(play).toHaveBeenCalledTimes(2));
    expect(pause).toHaveBeenCalled();
  });

  it('does not play historical, other-session or local-path requests', async () => {
    act(() => publishChatStreamEvent('chat', request('historical')));
    render(<Harness />);
    act(() => {
      publishChatStreamEvent('another-chat', request('other'));
      publishChatStreamEvent('chat', { type: 'play_media', mediaType: 'audio', path: 'C:\\song.wav' });
    });
    await act(async () => {});
    expect(play).not.toHaveBeenCalled();
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('offers manual playback when autoplay is blocked and stops when dismissed', async () => {
    play.mockRejectedValueOnce(new Error('NotAllowedError'));
    render(<Harness />);
    act(() => publishChatStreamEvent('chat', request('blocked')));
    expect((await screen.findByRole('alert')).textContent).toBe('Tap Play to listen to this audio.');
    fireEvent.click(screen.getByRole('button', { name: 'Play audio preview' }));
    await waitFor(() => expect(play).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Close audio player' }));
    expect(screen.queryByRole('region')).toBeNull();
    expect(pause).toHaveBeenCalled();
  });

  it('stops playback when the chat closes and ignores subsequent requests', async () => {
    const { rerender } = render(<Harness />);
    act(() => publishChatStreamEvent('chat', request('open')));
    await waitFor(() => expect(play).toHaveBeenCalledTimes(1));
    rerender(<Harness enabled={false} />);
    act(() => publishChatStreamEvent('chat', request('closed')));
    await act(async () => {});
    expect(screen.queryByRole('region')).toBeNull();
    expect(play).toHaveBeenCalledTimes(1);
    expect(pause).toHaveBeenCalled();
  });
});
