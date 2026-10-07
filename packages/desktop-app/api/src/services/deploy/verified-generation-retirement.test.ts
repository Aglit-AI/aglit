import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as net from 'net';
import {
  assertGenerationPathDeleted,
  assertGenerationPortClosed,
  assertGenerationPortRetired,
  waitForVerifiedGenerationRetirement,
} from './verified-generation-retirement';

describe('verified deployment retirement', () => {
  it('accepts a reused listener only after fresh replacement verification', async () => {
    const server = net.createServer(socket => socket.end());
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as net.AddressInfo).port;
    try {
      await expect(assertGenerationPortRetired(port, async () => false)).rejects.toThrow(
        'still listens'
      );
      await assertGenerationPortRetired(port, async () => true);
      await expect(
        assertGenerationPortRetired(port, async () => {
          throw new Error('ownership unavailable');
        })
      ).rejects.toThrow('ownership unavailable');
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close(error => (error ? reject(error) : resolve()))
      );
    }
    const verifyReplacement = jest.fn(async () => false);
    await assertGenerationPortRetired(port, verifyReplacement);
    expect(verifyReplacement).not.toHaveBeenCalled();
  });

  it('keeps deployment pending while old work drains; rechecks active ownership before success', async () => {
    let time = 0;
    let live = true;
    let deleted = false;
    let active = 'next';
    const reap = jest.fn(async () => {
      if (!live) deleted = true;
    });
    await waitForVerifiedGenerationRetirement({
      now: () => time,
      timeoutMs: 5_000,
      assertActive: () => {
        expect(active).toBe('next');
      },
      pending: () => (deleted ? [] : ['old']),
      reap,
      sleep: async ms => {
        expect(deleted).toBe(false);
        expect(live).toBe(true);
        active = 'next';
        time += ms;
        live = false;
      },
    });
    expect(reap).toHaveBeenCalledTimes(2);
    expect(deleted).toBe(true);
  });

  it('fails at the drain deadline without forcing live work to exit', async () => {
    let time = 0;
    const input = {
      now: () => time,
      timeoutMs: 2_000,
      assertActive: () => {},
      pending: () => ['approval-wait'],
      reap: jest.fn(async () => {}),
      sleep: async (ms: number) => {
        time += ms;
      },
    };
    await expect(waitForVerifiedGenerationRetirement(input)).rejects.toThrow('approval-wait');
    expect(time).toBe(2_000);
  });

  it('propagates cleanup failures and allows the same retirement to retry', async () => {
    let deleted = false;
    const failure = new Error('EACCES: old bundle');
    const input = {
      timeoutMs: 1_000,
      assertActive: () => {},
      pending: () => (deleted ? [] : ['old']),
      reap: jest
        .fn()
        .mockRejectedValueOnce(failure)
        .mockImplementation(async () => {
          deleted = true;
        }),
    };
    await expect(waitForVerifiedGenerationRetirement(input)).rejects.toBe(failure);
    expect(deleted).toBe(false);
    await waitForVerifiedGenerationRetirement(input);
    expect(deleted).toBe(true);
  });

  it('rejects an active-generation change during asynchronous cleanup', async () => {
    let active = true;
    await expect(
      waitForVerifiedGenerationRetirement({
        timeoutMs: 1_000,
        assertActive: () => {
          if (!active) throw new Error('active changed');
        },
        reap: async () => {
          active = false;
        },
        pending: () => [],
      })
    ).rejects.toThrow('active changed');
  });

  it('requires actual directory disappearance, including dangling symlinks', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'retirement-delete-'));
    const bundle = path.join(root, 'old');
    try {
      fs.mkdirSync(bundle);
      await expect(assertGenerationPathDeleted(bundle)).rejects.toThrow('still exists');
      fs.rmdirSync(bundle);
      await assertGenerationPathDeleted(bundle);
      fs.symlinkSync(path.join(root, 'missing'), bundle);
      await expect(assertGenerationPathDeleted(bundle)).rejects.toThrow('still exists');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects a live generation listener and accepts confirmed refusal after close', async () => {
    const server = net.createServer(socket => socket.end());
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as net.AddressInfo).port;
    try {
      await expect(assertGenerationPortClosed(port)).rejects.toThrow('still listens');
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close(error => (error ? reject(error) : resolve()))
      );
    }
    await assertGenerationPortClosed(port);
  });
});
