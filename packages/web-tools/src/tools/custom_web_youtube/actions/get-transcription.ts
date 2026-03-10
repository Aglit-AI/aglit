import type { YoutubeToolOutput } from '../shared/action-tool-types';

type GetTranscription = () => Promise<YoutubeToolOutput['data']>;

export const runGetTranscriptionAction = async (getTranscription: GetTranscription) =>
  getTranscription();
