import { useLayoutEffect } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

import { PersistentLiveStreamSurface } from './PersistentLiveStreamSurface';

describe('PersistentLiveStreamSurface', () => {
  it('keeps the same connected media element while layout targets are replaced', () => {
    const rootElement = document.createElement('div');
    const thumbnailTarget = document.createElement('div');
    const fullscreenTarget = document.createElement('div');
    document.body.append(rootElement, thumbnailTarget, fullscreenTarget);
    const root = createRoot(rootElement);
    let mountCount = 0;
    let unmountCount = 0;

    function MediaProbe() {
      useLayoutEffect(() => {
        mountCount += 1;
        return () => {
          unmountCount += 1;
        };
      }, []);
      return <video data-testid="persistent-media" />;
    }

    flushSync(() => {
      root.render(
        <PersistentLiveStreamSurface target={thumbnailTarget} animate={false}>
          <MediaProbe />
        </PersistentLiveStreamSurface>
      );
    });
    const originalVideo = rootElement.querySelector('video');
    expect(originalVideo?.isConnected).toBe(true);

    thumbnailTarget.remove();
    expect(originalVideo?.isConnected).toBe(true);

    flushSync(() => {
      root.render(
        <PersistentLiveStreamSurface target={fullscreenTarget} animate={false}>
          <MediaProbe />
        </PersistentLiveStreamSurface>
      );
    });

    expect(originalVideo).not.toBeNull();
    expect(rootElement.querySelector('video')).toBe(originalVideo);
    expect(originalVideo?.isConnected).toBe(true);
    expect(fullscreenTarget.querySelector('video')).toBeNull();
    expect(mountCount).toBe(1);
    expect(unmountCount).toBe(0);

    flushSync(() => root.unmount());
    expect(unmountCount).toBe(1);
    rootElement.remove();
    fullscreenTarget.remove();
  });

  it('animates from the last connected bounds when layout targets replace each other', () => {
    const rootElement = document.createElement('div');
    const thumbnailTarget = document.createElement('div');
    const fullscreenTarget = document.createElement('div');
    document.body.append(rootElement, thumbnailTarget, fullscreenTarget);
    const root = createRoot(rootElement);
    const makeRect = (left: number, top: number, width: number, height: number): DOMRect =>
      ({
        x: left,
        y: top,
        left,
        top,
        width,
        height,
        right: left + width,
        bottom: top + height,
        toJSON: () => ({}),
      }) as DOMRect;
    const rectSpy = jest
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function getMockRect(this: HTMLElement) {
        if (this === rootElement) {
          return makeRect(0, 0, 1200, 700);
        }
        if (this === thumbnailTarget) {
          return makeRect(720, 480, 160, 90);
        }
        if (this === fullscreenTarget) {
          return makeRect(0, 0, 1200, 700);
        }
        if (this.dataset.aglitPersistentLiveStreamSurface === 'true') {
          return makeRect(
            Number.parseFloat(this.style.left || '0'),
            Number.parseFloat(this.style.top || '0'),
            Number.parseFloat(this.style.width || '0'),
            Number.parseFloat(this.style.height || '0')
          );
        }
        return makeRect(0, 0, 0, 0);
      });
    const cancel = jest.fn();
    const animate = jest.fn(
      (_keyframes: Keyframe[] | PropertyIndexedKeyframes) => ({ cancel }) as unknown as Animation
    );
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      configurable: true,
      value: animate,
    });

    flushSync(() => {
      root.render(
        <PersistentLiveStreamSurface target={thumbnailTarget}>
          <video />
        </PersistentLiveStreamSurface>
      );
    });
    const originalVideo = rootElement.querySelector('video');
    flushSync(() => {
      root.render(
        <PersistentLiveStreamSurface target={null}>
          <video />
        </PersistentLiveStreamSurface>
      );
    });
    const surface = rootElement.querySelector<HTMLElement>(
      '[data-aglit-persistent-live-stream-surface="true"]'
    );
    expect(surface?.style.visibility).toBe('hidden');
    expect(surface?.style.pointerEvents).toBe('none');
    thumbnailTarget.remove();
    expect(originalVideo?.isConnected).toBe(true);
    flushSync(() => {
      root.render(
        <PersistentLiveStreamSurface target={fullscreenTarget}>
          <video />
        </PersistentLiveStreamSurface>
      );
    });

    expect(animate).toHaveBeenCalledTimes(1);
    expect(animate.mock.calls[0]?.[0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          transform: 'translate(720px, 480px) scale(0.13333333333333333, 0.12857142857142856)',
        }),
      ])
    );
    expect(rootElement.querySelector('video')).toBe(originalVideo);
    expect(originalVideo?.isConnected).toBe(true);
    expect(surface?.style.visibility).toBe('visible');
    expect(surface?.style.pointerEvents).toBe('');

    flushSync(() => root.unmount());
    rectSpy.mockRestore();
    delete (HTMLElement.prototype as { animate?: unknown }).animate;
    rootElement.remove();
    fullscreenTarget.remove();
  });
});
