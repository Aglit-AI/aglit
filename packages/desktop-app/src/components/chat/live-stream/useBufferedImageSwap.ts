import { useEffect, useRef, useState } from 'react';

function preloadAndDecodeImage(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (ok) resolve();
      else reject(new Error('Failed to load image'));
    };

    const img = new Image();
    img.decoding = 'async';
    img.onload = () => finish(true);
    img.onerror = () => finish(false);
    img.src = src;

    if (typeof img.decode === 'function') {
      img.decode()
        .then(() => finish(true))
        .catch(() => {
          // Some browsers can reject decode() even when the resource eventually loads.
          // The onload handler will resolve in that case.
        });
    }
  });
}

type BufferedImageSwapResult<T> = {
  src: string | undefined;
  value: T;
  isPending: boolean;
};

/**
 * Double-buffer image updates so the currently displayed image stays visible
 * until the next image has fully loaded/decoded.
 *
 * This prevents "black frame" flashes that can happen when updating <img src>
 * for large images, data URLs, or custom protocols.
 */
export function useBufferedImageSwap<T>(
  nextSrc: string | undefined,
  nextValue: T,
  opts?: {
    /**
     * When true (default), keep showing the previous image if the next image
     * fails to load.
     */
    keepPreviousOnError?: boolean;
  }
): BufferedImageSwapResult<T> {
  const keepPreviousOnError = opts?.keepPreviousOnError ?? true;
  const [src, setSrc] = useState<string | undefined>(nextSrc);
  const [value, setValue] = useState<T>(nextValue);
  const [isPending, setIsPending] = useState(false);
  const requestIdRef = useRef(0);

  useEffect(() => {
    // Always keep value aligned when src is stable.
    if (nextSrc === src) {
      setValue(nextValue);
      setIsPending(false);
      return;
    }

    if (!nextSrc) {
      // No incoming image - clear.
      requestIdRef.current += 1;
      setSrc(undefined);
      setValue(nextValue);
      setIsPending(false);
      return;
    }

    if (!src) {
      // First image - nothing to buffer against.
      requestIdRef.current += 1;
      setSrc(nextSrc);
      setValue(nextValue);
      setIsPending(false);
      return;
    }

    const requestId = (requestIdRef.current += 1);
    setIsPending(true);

    preloadAndDecodeImage(nextSrc)
      .then(() => {
        if (requestIdRef.current !== requestId) return;
        setSrc(nextSrc);
        setValue(nextValue);
        setIsPending(false);
      })
      .catch(() => {
        if (requestIdRef.current !== requestId) return;
        if (!keepPreviousOnError) {
          setSrc(nextSrc);
          setValue(nextValue);
        }
        setIsPending(false);
      });
  }, [keepPreviousOnError, nextSrc, nextValue, src]);

  return { src, value, isPending };
}

