import * as React from 'react';

import { CodePreview } from '../live-stream/CodePreview';

/** Shared text body for file responses and fetched file previews. */
export const FileTextContent = React.memo(function FileTextContent({
  content,
  heightClassName = 'h-36',
  language = 'plaintext',
}: {
  content: string;
  heightClassName?: string;
  language?: string;
}) {
  return (
    <div className={`${heightClassName} min-h-0 overflow-hidden rounded border border-border/60`}>
      <CodePreview value={content} language={language} textSize="xxs" compact />
    </div>
  );
});
