import { describe, expect, it } from '@jest/globals';

import { redactSessionPathForDisplay, redactSessionPathsInText } from './filePathPrivacy';

describe('filePathPrivacy', () => {
  it('redacts absolute session file paths', () => {
    expect(
      redactSessionPathForDisplay(
        '/Users/allen/Library/Application Support/Aglit AI (Dev)/agents/root-agent/sessions/abc-123/tool-use/files/output.txt'
      )
    ).toBe('[session]/tool-use/files/output.txt');
  });

  it('redacts windows session paths', () => {
    expect(
      redactSessionPathForDisplay(
        'C:\\Users\\allen\\AppData\\Roaming\\Aglit AI (Dev)\\agents\\root-agent\\sessions\\abc-123\\tool-use\\files\\output.txt'
      )
    ).toBe('[session]/tool-use/files/output.txt');
  });

  it('leaves non-session paths unchanged', () => {
    expect(redactSessionPathForDisplay('/Users/allen/Projects/aglit-ai/README.md')).toBe(
      '/Users/allen/Projects/aglit-ai/README.md'
    );
  });

  it('redacts session path tokens embedded in text', () => {
    expect(
      redactSessionPathsInText(
        'Found 1 file in /Users/allen/Library/Application Support/Aglit AI (Dev)/agents/root-agent/sessions/abc-123/tool-use/files/output.txt'
      )
    ).toBe('Found 1 file in [session]/tool-use/files/output.txt');
  });
});
