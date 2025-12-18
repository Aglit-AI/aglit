import { beforeEach, describe, expect, it } from '@jest/globals';
import { useState } from 'react';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';

import { useBufferedImageSwap } from './useBufferedImageSwap';

type PendingDecode = {
  promise: Promise<void>;
  resolve: () => void;
  reject: (err?: unknown) => void;
};

function createDeferred(): PendingDecode {
  let resolve!: () => void;
  let reject!: (err?: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('useBufferedImageSwap', () => {
  const pendingBySrc = new Map<string, PendingDecode>();

  beforeEach(() => {
    pendingBySrc.clear();

    class ImageMock {
      public decoding = 'auto';
      public onload: null | (() => void) = null;
      public onerror: null | (() => void) = null;
      private _src = '';

      set src(value: string) {
        this._src = value;
      }

      get src() {
        return this._src;
      }

      decode(): Promise<void> {
        const existing = pendingBySrc.get(this._src);
        if (existing) return existing.promise;
        const deferred = createDeferred();
        pendingBySrc.set(this._src, deferred);
        return deferred.promise;
      }
    }

    // @ts-expect-error - override global Image for tests
    global.Image = ImageMock;
  });

  it('keeps showing the previous src/value until the next image decodes', async () => {
    function Harness() {
      const [src, setSrc] = useState<string | undefined>('frame-a');
      const [value, setValue] = useState('A');
      const swap = useBufferedImageSwap(src, value);

      return (
        <div>
          <div id="state" data-src={swap.src ?? ''} data-value={swap.value} data-pending={swap.isPending ? '1' : '0'} />
          <button
            id="next"
            onClick={() => {
              setSrc('frame-b');
              setValue('B');
            }}
          />
        </div>
      );
    }

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(<Harness />);
    });

    const state = () => host.querySelector('#state') as HTMLDivElement;
    expect(state().dataset.src).toBe('frame-a');
    expect(state().dataset.value).toBe('A');
    expect(state().dataset.pending).toBe('0');

    await act(async () => {
      (host.querySelector('#next') as HTMLButtonElement).click();
    });

    // Still showing the previous image/value while decode is pending.
    expect(state().dataset.src).toBe('frame-a');
    expect(state().dataset.value).toBe('A');
    expect(state().dataset.pending).toBe('1');

    const deferred = pendingBySrc.get('frame-b');
    expect(deferred).toBeDefined();

    await act(async () => {
      deferred!.resolve();
      await deferred!.promise;
    });

    expect(state().dataset.src).toBe('frame-b');
    expect(state().dataset.value).toBe('B');
    expect(state().dataset.pending).toBe('0');

    await act(async () => {
      root.unmount();
    });
    host.remove();
  });
});
