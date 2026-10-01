import * as React from 'react';

import { CodePreview } from '../live-stream/CodePreview';

/** Shared text body for file responses and fetched file previews. */
export const FileTextContent = React.memo(function FileTextContent({
  content,
  heightClassName = 'h-36',
}: {
  content: string;
  heightClassName?: string;
}) {
  return (
    <CodePreview
      value={content}
      language="plaintext"
      textSize="xxs"
      compact
      className={`${heightClassName} rounded border border-border/60`}
    />
  );
});
