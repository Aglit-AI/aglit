type YoutubeAction =
  | 'open'
  | 'search'
  | 'play'
  | 'get_transcription'
  | 'google_login_assist'
  | 'list_watch_history';

type InputLike = {
  action: YoutubeAction;
  query?: string;
  videoUrl?: string;
  videoId?: string;
};

type BuildSearchUrl = (query: string) => string;
type BuildVideoUrl = (videoId: string) => string;

export const resolveTargetUrl = (
  input: InputLike,
  baseUrl: string,
  buildSearchUrl: BuildSearchUrl,
  buildVideoUrl: BuildVideoUrl
) => {
  if (input.action === 'get_transcription') {
    if (input.videoUrl) return input.videoUrl;
    if (input.videoId) return buildVideoUrl(input.videoId);
    if (input.query) return buildSearchUrl(input.query);
    throw new Error('get_transcription requires either videoUrl, videoId, or query parameter.');
  }
  if (input.action === 'search' || input.action === 'play') {
    if (!input.query) throw new Error('query is required for search or play actions.');
    return buildSearchUrl(input.query);
  }
  if (input.action === 'list_watch_history') {
    return `${baseUrl}/feed/history`;
  }
  return baseUrl;
};
