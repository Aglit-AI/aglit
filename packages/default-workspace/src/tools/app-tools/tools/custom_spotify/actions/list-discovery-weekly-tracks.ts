type ListDiscoveryWeeklyTracksActionArgs = {
  limit?: number;
  listDiscoveryWeeklyTracksFromLocalCache: (
    limit: number
  ) => Promise<{ tracks: Array<Record<string, unknown>>; diagnostics?: Record<string, unknown> }>;
};

export const runListDiscoveryWeeklyTracksAction = async ({
  limit,
  listDiscoveryWeeklyTracksFromLocalCache,
}: ListDiscoveryWeeklyTracksActionArgs): Promise<Record<string, unknown>> => {
  const safeLimit = Math.max(1, Math.min(limit || 5, 25));
  const localResult = await listDiscoveryWeeklyTracksFromLocalCache(safeLimit);
  const tracks = localResult.tracks.slice(0, safeLimit);

  return {
    foundDiscoveryWeekly: tracks.length > 0,
    method: 'spotify-local-cache',
    playlistName: 'Discover Weekly (Local)',
    trackCount: tracks.length,
    tracksJson: JSON.stringify(tracks),
    ...(localResult.diagnostics ? { diagnostics: localResult.diagnostics } : {}),
  };
};
