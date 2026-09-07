import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';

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
    const update = () => setHasResponsePreview(node.hasChildNodes());
    update();
    // Response renderers can resolve asynchronously without a parent rerender.
    const observer = new MutationObserver(update);
    observer.observe(node, { childList: true });
    return () => observer.disconnect();
  }, [response]);

  return (
    <>
      <div ref={responseRef} data-tool-preview-response>
        {response}
      </div>
      {!hasResponsePreview && <div data-tool-preview-request>{request}</div>}
    </>
  );
}
