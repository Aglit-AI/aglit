/** Session/device query parameters are routing scope, not part of the media extension. */
export const isTerminalTranscriptPath = (path: string | null | undefined): boolean =>
  typeof path === 'string' && path.split(/[?#]/, 1)[0].toLowerCase().endsWith('.ansi');

/** Recognizes captured terminal proof images (PNG snapshots) by extension. */
export const isTerminalProofImagePath = (path: string | null | undefined): boolean =>
  typeof path === 'string' && path.split(/[?#]/, 1)[0].toLowerCase().endsWith('.png');
