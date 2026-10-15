type PlayActionArgs = {
  query?: string;
  searchAndPlay: (query: string) => Promise<Record<string, unknown>>;
  playSpotify: () => void;
  sleep: (ms: number) => Promise<void>;
  getCurrentTrack: () => { name: string; artist: string; album: string; isPlaying: boolean };
  trackMatchesQuery: (track: { name: string; artist: string }, query: string) => boolean;
  playViaSearchField: (query: string) => Promise<{ played: boolean; method: string }>;
  triggerAvatarDance: () => Promise<void>;
};

export const runPlayAction = async ({
  query,
  searchAndPlay,
  playSpotify,
  sleep,
  getCurrentTrack,
  trackMatchesQuery,
  playViaSearchField,
  triggerAvatarDance,
}: PlayActionArgs): Promise<Record<string, unknown>> => {
  const data: Record<string, unknown> = query
    ? { ...(await searchAndPlay(query)), method: 'native-app', query }
    : (playSpotify(), { played: true, method: 'native-app', resumed: true });

  await sleep(500);
  const track = getCurrentTrack();
  data.currentTrack = track;
  data.matchedQuery = trackMatchesQuery(track, query ?? '');
  if (query && data.matchedQuery === false) {
    const retry = await playViaSearchField(query);
    data.playMethod = retry.method;
    data.played = retry.played;
    const retryTrack = getCurrentTrack();
    data.currentTrack = retryTrack;
    data.matchedQuery = trackMatchesQuery(retryTrack, query);
  }
  if ((data.currentTrack as { isPlaying?: boolean })?.isPlaying) await triggerAvatarDance();
  return data;
};
