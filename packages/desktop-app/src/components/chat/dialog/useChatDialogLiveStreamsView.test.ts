jest.mock('../../../api/runtime-api', () => ({
  runtimeAPI: {},
}));

import { filterPublicStreamsForSession } from './useChatDialogLiveStreamsView';

describe('filterPublicStreamsForSession', () => {
  it('keeps retained public stream frames scoped to the selected session', () => {
    const currentSessionStream = {
      streamId: 'display-1',
      sessionId: 'session-current',
    } as any;
    const sharedSessionlessStream = {
      streamId: 'display-shared',
    } as any;
    const stalePreviousSessionStream = {
      streamId: 'display-previous',
      sessionId: 'session-previous',
    } as any;

    expect(
      filterPublicStreamsForSession(
        [stalePreviousSessionStream, currentSessionStream, sharedSessionlessStream],
        'session-current'
      ).map(stream => stream.streamId)
    ).toEqual(['display-1']);
  });

  it('keeps sessionless streams only before the scoped session resolves', () => {
    const sessionlessStream = {
      streamId: 'display-shared',
    } as any;

    expect(
      filterPublicStreamsForSession([sessionlessStream], null).map(stream => stream.streamId)
    ).toEqual(['display-shared']);
  });
});
