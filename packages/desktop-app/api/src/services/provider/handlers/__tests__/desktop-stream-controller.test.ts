import { shouldShowDesktopPreparingPlaceholder } from '../desktop-stream-controller';

describe('shouldShowDesktopPreparingPlaceholder', () => {
  const streamId = 'session-desktop-display-1';

  it('returns true when no existing state is available', () => {
    expect(shouldShowDesktopPreparingPlaceholder(null, streamId)).toBe(true);
  });

  it('returns false when a finalized snapshot already has persisted frames', () => {
    const state: Record<string, unknown> = {
      [streamId]: {
        status: 'ended',
        media: {
          kind: 'image',
          path: '/agents/a/sessions/b/live-streams/frame-0001.jpg',
          metadata: {
            frameCount: 42,
          },
        },
      },
    };

    expect(shouldShowDesktopPreparingPlaceholder(state, streamId)).toBe(false);
  });

  it('returns true when the previous snapshot only contains placeholder text', () => {
    const state: Record<string, unknown> = {
      [streamId]: {
        status: 'ended',
        media: {
          kind: 'text',
          text: 'Capturing Desktop #1…',
        },
      },
    };

    expect(shouldShowDesktopPreparingPlaceholder(state, streamId)).toBe(true);
  });
});
