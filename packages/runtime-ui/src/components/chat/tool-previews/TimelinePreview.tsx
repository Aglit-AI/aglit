import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';

const hasRenderedPreview = (container: HTMLElement): boolean => {
  if (container.textContent?.trim()) {
    return true;
  }

  if (container.querySelector('img, video, canvas, svg, iframe, object, embed')) {
    return true;
  }

  return Array.from(container.querySelectorAll<HTMLElement>('*')).some(element => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  });
};

/** Prefer a rendered response, retaining the request when its renderer returns nothing. */
export function TimelinePreview({
  request,
  response,
}: {
  request: ReactNode;
  response: ReactNode;
}) {
  const responseRef = useRef<HTMLDivElement>(null);
  const [hasResponsePreview, setHasResponsePreview] = useState(false);

  useLayoutEffect(() => {
    const node = responseRef.current;
    if (!node) return;
    const update = () => setHasResponsePreview(hasRenderedPreview(node));
    update();
    // Response renderers can resolve asynchronously without a parent rerender.
    const observer = new MutationObserver(update);
    observer.observe(node, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });
    return () => observer.disconnect();
  }, [response]);

  return (
    <>
      <div
        ref={responseRef}
        data-tool-preview-response
        className={hasResponsePreview ? 'timeline-preview-response-enter' : undefined}
      >
        {response}
      </div>
      {!hasResponsePreview && <div data-tool-preview-request>{request}</div>}
    </>
  );
}
