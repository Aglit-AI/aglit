import fs from 'node:fs';
import path from 'node:path';

describe('assistant final response card presentation', () => {
  const source = fs.readFileSync(path.join(__dirname, 'TextMessageItem.tsx'), 'utf8');

  it('keeps a terminal completion response in its own card without attached pills or previews', () => {
    expect(source).toMatch(
      /const isResponseOnlyCard\s*=\s*\n\s*isFinalMessage\s*\|\|\s*\n\s*hasAttachedResponseOnlyFinalization/
    );
    expect(source).toContain(
      'if (!isAssistantMessage || truncateToOneLine || isResponseOnlyCard) {'
    );
    expect(source).toContain('if (isResponseOnlyCard) {');
    expect(source).toMatch(/if \(isResponseOnlyCard\) \{\s*return null;\s*\}/);
    expect(source).toContain(
      '(isToolExecutionHiddenFromPill(tool) && !isDedicatedTerminalPreviewExecution(tool))'
    );
  });
});
