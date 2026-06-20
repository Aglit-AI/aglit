import {
  buildServerPortCandidates,
  readActiveRuntimeGenerationPortFromState,
} from './mcp-stdio-port-discovery';

describe('mcp stdio port discovery helpers', () => {
  it('extracts the active runtime generation main port from deploy state', () => {
    expect(
      readActiveRuntimeGenerationPortFromState({
        'runtime-generations': {
          activeGenerationId: 'gen-active',
          generations: {
            'gen-old': { mainPort: 49377 },
            'gen-active': { mainPort: 49437 },
          },
        },
      })
    ).toBe('49437');
  });

  it('tries the active runtime port before stale explicit and fallback ports', () => {
    expect(
      buildServerPortCandidates({
        activeRuntimePort: '49437',
        candidatePorts: ['49117', '49217', '49437'],
        explicitPort: '49377',
        fallbackPort: '49117',
      })
    ).toEqual(['49437', '49117', '49217', '49377']);
  });

  it('ignores invalid ports and de-duplicates candidates', () => {
    expect(
      buildServerPortCandidates({
        activeRuntimePort: ' ',
        candidatePorts: ['49117', 'abc', '49117'],
        explicitPort: '49217',
        fallbackPort: null,
      })
    ).toEqual(['49117', '49217']);
  });
});
