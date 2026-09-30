const TEXT_PROOF_EXTENSIONS = new Set([
  '.ansi',
  '.txt',
  '.log',
  '.md',
  '.json',
  '.yaml',
  '.yml',
  '.csv',
  '.tsv',
  '.xml',
  '.html',
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.patch',
  '.diff',
  '.py',
  '.sh',
]);

export const isTextProofPath = (filePath: string): boolean =>
  TEXT_PROOF_EXTENSIONS.has(filePath.match(/\.[^./\\]+$/u)?.[0].toLowerCase() ?? '');
