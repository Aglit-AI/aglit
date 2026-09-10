import {
  parseMacVmStatAvailableBytes,
  parseSupervisorSocketOccupancy,
} from './computer-metrics-service';

describe('computer metrics service', () => {
  it('counts macOS inactive/speculative/purgeable pages as available memory', () => {
    const output = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                3953.
Pages active:                            270472.
Pages inactive:                          270039.
Pages speculative:                          244.
Pages throttled:                              0.
Pages wired down:                         96472.
Pages purgeable:                            726.
`;

    expect(parseMacVmStatAvailableBytes(output)).toBe((3953 + 270039 + 244 + 726) * 16384);
  });

  it('returns null when vm_stat output is not parseable', () => {
    expect(parseMacVmStatAvailableBytes('not vm_stat')).toBeNull();
  });

  it('counts occupied supervisor and generation proxy sockets from lsof', () => {
    const output = `COMMAND   PID USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME
Aglit\\x20  1 admin   40u  IPv4 0x1      0t0  TCP 127.0.0.1:49118 (LISTEN)
Aglit\\x20  1 admin   62u  IPv4 0x2      0t0  TCP 127.0.0.1:49118->127.0.0.1:50001 (ESTABLISHED)
cloudflar  2 admin    9u  IPv4 0x3      0t0  TCP 127.0.0.1:50001->127.0.0.1:49118 (ESTABLISHED)
Aglit\\x20  3 admin   41u  IPv4 0x4      0t0  TCP 127.0.0.1:49238 (LISTEN)
Aglit\\x20  3 admin   51u  IPv4 0x5      0t0  TCP 127.0.0.1:49238->127.0.0.1:60001 (ESTABLISHED)
`;
    expect(parseSupervisorSocketOccupancy(output)).toEqual({
      socketsOpen: 1,
      proxySocketsOpen: 1,
    });
  });
});

describe('nonblocking metrics refresh', () => {
  it('returns promptly and shares a pending OS probe across repeated requests', async () => {
    const childProcess = require('child_process');
    const fs = require('fs');
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    const callbacks: Array<(...args: any[]) => void> = [];
    const exec = jest.spyOn(childProcess, 'execFile').mockImplementation((...args: any[]) => {
      callbacks.push(args[args.length - 1]);
      return {};
    });
    const stat = jest
      .spyOn(fs.promises, 'statfs')
      .mockResolvedValue({ blocks: 100, bfree: 40, bsize: 4096 });
    try {
      // Load after installing the spy because promisify captures the function.
      let Service: any;
      jest.isolateModules(() => {
        Service = require('./computer-metrics-service').ComputerMetricsService;
      });
      const service = new Service();
      const first = service.getMetrics();
      expect(first.aglit.socketsOpen).toBeNull();
      expect(service.getMetrics()).toBe(first);
      let admissionResolved = false;
      const admission = service.getFreshMetrics().then((metrics: any) => {
        admissionResolved = true;
        return metrics;
      });
      await Promise.resolve();
      expect(admissionResolved).toBe(false);
      expect(exec).toHaveBeenCalledTimes(3);
      expect(stat).toHaveBeenCalledTimes(1);
      callbacks[0](null, {
        stdout:
          'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 100.\nPages inactive: 100.',
        stderr: '',
      });
      callbacks[1](null, { stdout: '', stderr: '' });
      callbacks[2](null, { stdout: '1024', stderr: '' });
      await service.probeRefresh;
      expect((await admission).system.memoryPercent).not.toBeNull();
      expect(service.getMetrics().aglit.socketsOpen).toBe(0);
      expect(exec).toHaveBeenCalledTimes(3);
    } finally {
      exec.mockRestore();
      stat.mockRestore();
      Object.defineProperty(process, 'platform', originalPlatform);
    }
  });
});
