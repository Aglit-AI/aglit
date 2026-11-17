import * as React from 'react';

import { CodePreview } from '../live-stream/CodePreview';
import { getLanguageFromPath } from '../tool-previews/helpers';

/** Shared text body for file responses and fetched file previews. */
export const FileTextContent = React.memo(function FileTextContent({
  content,
  filePath,
  heightClassName = 'h-36',
  language,
}: {
  content: string;
  filePath?: string;
  heightClassName?: string;
  language?: string;
}) {
  return (
    <div className={`${heightClassName} min-h-0 overflow-hidden rounded border border-border/60`}>
      <CodePreview
        value={content}
        language={language ?? getLanguageFromPath(filePath) ?? 'plaintext'}
        textSize="xxs"
        compact
      />
    </div>
  );
});
