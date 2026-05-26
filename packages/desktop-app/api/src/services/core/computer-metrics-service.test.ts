import { parseMacVmStatAvailableBytes } from './computer-metrics-service';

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
});
