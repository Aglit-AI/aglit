import { getAgentWakeWords } from './wakeWordUtils';

describe('getAgentWakeWords', () => {
  it('returns explicitly configured wake words', () => {
    expect(
      getAgentWakeWords({
        name: 'GA Direct Typing Submit E2E',
        wakeWords: ['ga_direct_typing_submit_e2e'],
      })
    ).toEqual(['ga_direct_typing_submit_e2e']);
  });

  it('trims and filters empty configured wake words', () => {
    expect(
      getAgentWakeWords({
        name: 'Lucas Assistant',
        wakeWords: ['  hey lucas  ', '', '   '],
      })
    ).toEqual(['hey lucas']);
  });

  it('does not derive wake words from name when none are configured', () => {
    expect(
      getAgentWakeWords({
        name: 'Lucas Assistant',
        wakeWords: [],
      })
    ).toEqual([]);
  });
});
