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
