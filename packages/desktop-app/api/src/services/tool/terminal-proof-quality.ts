import * as fsPromises from 'fs/promises';

const QUALITY_METADATA_SUFFIX = '.quality.json';

const TERMINAL_PROOF_QUALITY_PATTERNS: Array<{ code: string; pattern: RegExp }> = [
  {
    code: 'shell_continuation_prompt',
    pattern: /(?:^|\s)(?:quote|dquote|heredoc|cmdsubst|math)>/i,
  },
  {
    code: 'interrupted_command',
    pattern: /(?:^|\s)\^C(?:\s|$)/,
  },
  {
    code: 'shell_error',
    pattern:
      /\b(?:command not found|parse error|syntax error|permission denied|no such file or directory)\b/i,
  },
];

export const getTerminalProofQualityWarnings = (lines: readonly string[]): string[] => {
  const joined = lines.join('\n');
  return TERMINAL_PROOF_QUALITY_PATTERNS.filter(({ pattern }) => pattern.test(joined)).map(
    ({ code }) => code
  );
};

export const writeTerminalProofQualityMetadata = async (
  imagePath: string,
  warnings: readonly string[]
): Promise<void> => {
  await fsPromises.writeFile(
    `${imagePath}${QUALITY_METADATA_SUFFIX}`,
    `${JSON.stringify({ version: 1, warnings: [...new Set(warnings)] })}\n`,
    'utf8'
  );
};

export const readTerminalProofQualityWarnings = async (imagePath: string): Promise<string[]> => {
  try {
    const parsed = JSON.parse(
      await fsPromises.readFile(`${imagePath}${QUALITY_METADATA_SUFFIX}`, 'utf8')
    ) as { warnings?: unknown };
    return Array.isArray(parsed.warnings)
      ? parsed.warnings.filter(
          (warning): warning is string => typeof warning === 'string' && warning.length > 0
        )
      : [];
  } catch {
    return [];
  }
};
