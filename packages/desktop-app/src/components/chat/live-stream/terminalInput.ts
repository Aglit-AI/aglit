import type { Terminal } from '@xterm/xterm';

/** Snapshot viewers must not answer PTY queries through onData. Consume the
 * queries at the output parser so keyboard/paste bytes (including modified F3,
 * which can look exactly like a cursor report) remain untouched.
 */
export function suppressTerminalProtocolReplies(terminal: Pick<Terminal, 'parser'>): () => void {
  const { parser } = terminal;
  const registrations = [
    ...[10, 11, 12].map(command => parser.registerOscHandler(command, data => data === '?')),
    parser.registerOscHandler(4, data => data.split(';').some(value => value === '?')),
    ...[
      { final: 'c' },
      { prefix: '>', final: 'c' },
      { final: 'n' },
      { prefix: '?', final: 'n' },
      { intermediates: '$', final: 'p' },
      { prefix: '?', intermediates: '$', final: 'p' },
    ].map(identifier => parser.registerCsiHandler(identifier, () => true)),
    // Window reports are queries 14/16/18/20/21. Preserve other window controls.
    parser.registerCsiHandler({ final: 't' }, params =>
      [14, 16, 18, 20, 21].includes(Number(params[0]))
    ),
    parser.registerDcsHandler({ intermediates: '$', final: 'q' }, () => true),
    parser.registerDcsHandler({ intermediates: '+', final: 'q' }, () => true),
  ];
  return () => registrations.forEach(registration => registration.dispose());
}
