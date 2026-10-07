import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readProviderInvocationRegistry } from './provider-invocation-registry';

describe('provider ownership registry reads', () => {
  let directory: string;
  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-owner-read-'));
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await fs.rm(directory, { recursive: true, force: true });
  });

  it('keeps the event loop responsive and shares only outstanding reads', async () => {
    let release!: (names: string[]) => void;
    const blocked = new Promise<string[]>(resolve => {
      release = resolve;
    });
    const read = jest.spyOn(fs, 'readdir').mockImplementationOnce(() => blocked as any);
    const first = readProviderInvocationRegistry(directory);
    const second = readProviderInvocationRegistry(directory);
    expect(first).toBe(second);
    let settled = false;
    void first.then(() => {
      settled = true;
    });
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(settled).toBe(false);
    expect(read).toHaveBeenCalledTimes(1);
    release([]);
    expect(await first).toEqual([]);
    expect(await readProviderInvocationRegistry(directory)).toEqual([]);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('bounds disk concurrency and skips corrupt or unrelated files', async () => {
    for (let index = 0; index < 24; index++) {
      await fs.writeFile(path.join(directory, `${index}.json`), JSON.stringify({ pid: index + 1 }));
    }
    await fs.writeFile(path.join(directory, 'corrupt.json'), '{');
    await fs.writeFile(path.join(directory, 'unrelated.txt'), '{}');
    const original = fs.readFile.bind(fs);
    let active = 0;
    let maximum = 0;
    jest.spyOn(fs, 'readFile').mockImplementation(((...args: any[]) => {
      active++;
      maximum = Math.max(maximum, active);
      return (original as any)(...args).finally(() => {
        active--;
      });
    }) as any);
    const records = await readProviderInvocationRegistry(directory);
    expect(records).toHaveLength(24);
    expect(maximum).toBeLessThanOrEqual(8);
    expect(active).toBe(0);
  });

  it('observes changed ownership after a completed read', async () => {
    const filename = path.join(directory, 'owner.json');
    await fs.writeFile(filename, JSON.stringify({ pid: 11, sessionId: 'first' }));
    expect((await readProviderInvocationRegistry(directory))[0].record.pid).toBe(11);
    await fs.writeFile(filename, JSON.stringify({ pid: 22, sessionId: 'second' }));
    expect((await readProviderInvocationRegistry(directory))[0].record.pid).toBe(22);
  });

  it('propagates directory failures without retaining a failed snapshot', async () => {
    const missing = path.join(directory, 'missing');
    await expect(readProviderInvocationRegistry(missing)).rejects.toMatchObject({ code: 'ENOENT' });
    await fs.mkdir(missing);
    expect(await readProviderInvocationRegistry(missing)).toEqual([]);
  });
});
