import { Terminal } from '@xterm/headless';
import { suppressTerminalProtocolReplies } from './terminalInput';

describe('terminal snapshot protocol replies', () => {
  it('reproduces query feedback, suppresses snapshot replies, and preserves user input', async () => {
    const terminal = new Terminal({ allowProposedApi: true });
    const send = jest.fn();
    terminal.onData(send);
    const snapshot =
      '\u001b]10;?\u0007\u001b]11;?\u0007\u001b[6n\u001b[c\u001b[>c\u001b[?25$p\u001bP$qm\u001b\\';
    const writeSnapshot = () => new Promise<void>(resolve => terminal.write(snapshot, resolve));
    let cleanup = () => {};
    try {
      await writeSnapshot();
      expect(send.mock.calls.length).toBeGreaterThanOrEqual(4);
      expect(send.mock.calls.some(([reply]) => reply.endsWith('R'))).toBe(true);
      send.mockClear();
      cleanup = suppressTerminalProtocolReplies(terminal);
      await writeSnapshot();
      await writeSnapshot();
      expect(send).not.toHaveBeenCalled();
      const inputs = [
        'echo hello\r',
        '\u001b[A',
        '\u001b[1;2R',
        '\u0003',
        '\u001b[200~rgb:test\u001b[201~',
      ];
      for (const input of inputs) terminal.input(input, true);
      expect(send.mock.calls).toEqual(inputs.map(input => [input]));
      cleanup();
      cleanup = () => {};
      send.mockClear();
      await writeSnapshot();
      expect(send).toHaveBeenCalled();
    } finally {
      cleanup();
      terminal.dispose();
    }
  });

  it.each([4, 10, 11, 12])(
    'suppresses OSC %s color queries while allowing color updates',
    command => {
      const handlers = new Map<number, (data: string) => boolean>();
      const disposals: jest.Mock[] = [];
      const register = jest.fn(() => {
        const dispose = jest.fn();
        disposals.push(dispose);
        return { dispose };
      });
      const parser = {
        registerOscHandler: jest.fn((id: number, callback: (data: string) => boolean) => {
          handlers.set(id, callback);
          return register();
        }),
        registerCsiHandler: register,
        registerDcsHandler: register,
      };
      const cleanup = suppressTerminalProtocolReplies({ parser } as any);
      const handler = handlers.get(command)!;
      expect(handler(command === 4 ? '1;?' : '?')).toBe(true);
      expect(handler(command === 4 ? '1;rgb:ffff/0000/0000' : 'rgb:ffff/0000/0000')).toBe(false);
      cleanup();
      expect(disposals.every(dispose => dispose.mock.calls.length === 1)).toBe(true);
    }
  );
});
