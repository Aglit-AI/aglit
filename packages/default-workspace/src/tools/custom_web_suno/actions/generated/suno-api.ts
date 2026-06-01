import * as fs from 'node:fs';
import * as path from 'node:path';
import { sleep } from '../../../web-sdk';
import {
  getMimeTypeForFilePath,
  sunoProxyFetch,
  uploadFileToSignedForm,
} from '../../suno-proxy-client';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'suno';

type JsonRecord = Record<string, unknown>;

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const toFiniteNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

const toBoolean = (value: unknown): boolean | undefined =>
  typeof value === 'boolean' ? value : undefined;

const toStringArray = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  return value.map(toNonEmptyString).filter((item): item is string => Boolean(item));
};

const randomUuid = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;

const normalizeSunoModel = (model: string): string => {
  if (model === 'chirp-v4-5' || model === 'v4.5' || model === 'v4.5-all') return 'chirp-auk-turbo';
  if (model === 'chirp-v5-5' || model === 'v5.5' || model === 'v5.5-all') return 'chirp-fenix';
  return model;
};

const toRecord = (value: unknown): JsonRecord =>
  value && typeof value === 'object' ? (value as JsonRecord) : {};

const summarizeBilling = (data: unknown): JsonRecord => {
  const record = toRecord(data);
  return {
    totalCreditsLeft: record.total_credits_left ?? record.credits,
    monthlyLimit: record.monthly_limit,
    monthlyUsage: record.monthly_usage,
    subscriptionType: record.subscription_type,
    isActive: record.is_active,
  };
};

const extractClips = (data: unknown): unknown[] => {
  const record = toRecord(data);
  return Array.isArray(record.clips) ? record.clips : Array.isArray(data) ? data : [];
};

const clipIdsFromGenerateResponse = (data: unknown): string[] =>
  extractClips(data)
    .map(clip =>
      clip && typeof clip === 'object' ? toNonEmptyString((clip as JsonRecord).id) : undefined
    )
    .filter((id): id is string => Boolean(id));

const runSunoProxyRequest = async (
  method: 'GET' | 'POST',
  path: string,
  body?: JsonRecord,
  query?: Record<string, unknown>
): Promise<unknown> => sunoProxyFetch(method, path, body, query);

const getFirstAudioPath = (input: JsonRecord): string | undefined =>
  toNonEmptyString(input.audioPath) ||
  toNonEmptyString(input.audioFilePath) ||
  toNonEmptyString(input.audioInputPath) ||
  toStringArray(input.audioPaths)[0] ||
  toStringArray(input.audioFilePaths)[0] ||
  toStringArray(input.audioInputPaths)[0] ||
  toStringArray(input.fileAssetPaths)[0];

const getFileExtension = (filePath: string): string => {
  const ext = path.extname(filePath).replace(/^\./, '').toLowerCase();
  if (!ext) throw new Error(`Audio file must have an extension: ${filePath}`);
  return ext === 'm4a' ? 'mp4' : ext;
};

const getUploadId = (value: unknown): string => {
  const record = toRecord(value);
  const uploadId =
    toNonEmptyString(record.id) ||
    toNonEmptyString(record.upload_id) ||
    toNonEmptyString(record.uploadId);
  if (!uploadId) throw new Error(`Suno upload response did not include an upload ID.`);
  return uploadId;
};

const getUploadUrl = (value: unknown): string => {
  const record = toRecord(value);
  const url = toNonEmptyString(record.url) || toNonEmptyString(record.upload_url);
  if (!url) throw new Error(`Suno upload response did not include a signed upload URL.`);
  return url;
};

const getUploadFields = (value: unknown): Record<string, unknown> => {
  const record = toRecord(value);
  return toRecord(record.fields);
};

const getClipId = (value: unknown): string | undefined => {
  const record = toRecord(value);
  return (
    toNonEmptyString(record.clip_id) ||
    toNonEmptyString(record.clipId) ||
    toNonEmptyString(record.id)
  );
};

const pollUploadStatus = async (uploadId: string, waitMs: number): Promise<unknown> => {
  const deadline = Date.now() + waitMs;
  let latest: unknown;
  while (Date.now() < deadline) {
    latest = await runSunoProxyRequest('GET', `/api/uploads/audio/${encodeURIComponent(uploadId)}/`);
    const status = String(toRecord(latest).status || '').toLowerCase();
    if (status === 'complete' || status === 'error') return latest;
    await sleep(4_000);
  }
  return latest;
};

const uploadAudioClip = async (input: JsonRecord): Promise<JsonRecord> => {
  const audioPath = getFirstAudioPath(input);
  if (!audioPath) throw new Error('api_upload_audio requires audioPath or fileAssetPaths[0].');
  const resolved = path.resolve(audioPath);
  if (!fs.existsSync(resolved)) throw new Error(`Audio file not found: ${resolved}`);

  const uploadType = toNonEmptyString(input.uploadType) || 'file_upload';
  const fileName = toNonEmptyString(input.fileName) || path.basename(resolved);
  const mimeType = toNonEmptyString(input.mimeType) || getMimeTypeForFilePath(resolved);
  const uploadInit = await runSunoProxyRequest('POST', '/api/uploads/audio/', {
    extension: getFileExtension(resolved),
    is_stem_mix: toBoolean(input.isStemMix) ?? false,
    upload_type: uploadType,
  });
  const uploadId = getUploadId(uploadInit);
  const directUpload = await uploadFileToSignedForm({
    url: getUploadUrl(uploadInit),
    fields: getUploadFields(uploadInit),
    filePath: resolved,
    fileName,
    mimeType,
  });

  await runSunoProxyRequest('POST', `/api/uploads/audio/${encodeURIComponent(uploadId)}/upload-finish/`, {
    upload_type: uploadType,
    upload_filename: fileName,
  });
  const waitMs = Math.max(5_000, Math.min(240_000, Math.floor(toFiniteNumber(input.waitMs) || 120_000)));
  const uploadStatus = await pollUploadStatus(uploadId, waitMs);
  const status = String(toRecord(uploadStatus).status || '').toLowerCase();
  if (status && status !== 'complete') {
    throw new Error(
      `Suno audio upload did not complete: ${JSON.stringify({
        status,
        errorType: toRecord(uploadStatus).error_type,
        errorMessage: toRecord(uploadStatus).error_message,
      })}`
    );
  }

  let initializedClip: unknown;
  let metadata: unknown;
  if (toBoolean(input.initializeClip) ?? true) {
    initializedClip = await runSunoProxyRequest(
      'POST',
      `/api/uploads/audio/${encodeURIComponent(uploadId)}/initialize-clip/`,
      {
        downbeats: Array.isArray(input.downbeats) ? input.downbeats : undefined,
      }
    );
    const clipId = getClipId(initializedClip);
    if (clipId) {
      metadata = await runSunoProxyRequest('POST', `/api/gen/${encodeURIComponent(clipId)}/set_metadata/`, {
        title: toNonEmptyString(input.title) || toRecord(uploadStatus).title || path.basename(fileName, path.extname(fileName)),
        lyrics: toNonEmptyString(input.lyrics) || undefined,
        is_audio_upload_tos_accepted: true,
        skipNotification: true,
        showSuccessToast: false,
      });
    }
  }

  return {
    uploadId,
    clipId: getClipId(initializedClip),
    uploadStatus,
    initializedClip,
    metadata,
    directUpload: {
      status: directUpload.status,
      url: directUpload.url,
    },
  };
};

const buildGenerateBody = (input: JsonRecord, audioClipId?: string): JsonRecord => {
  const lyrics =
    toNonEmptyString(input.lyrics) ||
    toNonEmptyString(input.prompt) ||
    'A short upbeat instrumental demo.';
  const tags = toNonEmptyString(input.style) || toNonEmptyString(input.tags) || 'upbeat, concise';
  const title = toNonEmptyString(input.title) || 'Aglit API Test';
  const model = normalizeSunoModel(toNonEmptyString(input.model) || 'chirp-v4-5');
  const makeInstrumental = toBoolean(input.instrumental) ?? false;
  const audioCondition =
    toNonEmptyString(input.audioCondition) ||
    (input.action === 'api_extend_song' ? 'extend' : input.action === 'api_generate_from_audio' ? 'cover' : 'cover');
  const startSeconds = toFiniteNumber(input.audioStartSeconds ?? input.startSeconds);
  const endSeconds = toFiniteNumber(input.audioEndSeconds ?? input.endSeconds);

  const body: JsonRecord = {
    artist_clip_id: null,
    artist_end_s: null,
    artist_start_s: null,
    continue_at: null,
    continue_clip_id: null,
    continued_aligned_prompt: null,
    cover_clip_id: null,
    cover_end_s: null,
    cover_start_s: null,
    generation_type: 'TEXT',
    make_instrumental: makeInstrumental,
    metadata: {
      create_mode: 'custom',
      create_session_token: randomUuid(),
      disable_volume_normalization: false,
      is_max_mode: false,
      web_client_pathname: '/create',
    },
    mv: model,
    negative_tags: toNonEmptyString(input.negativeTags) || '',
    override_fields: [],
    persona_id: null,
    prompt: lyrics,
    tags,
    title,
    token: null,
    token_provider: null,
    transaction_uuid: randomUuid(),
    user_uploaded_images_b64: null,
  };

  if (audioClipId) {
    const metadata = toRecord(body.metadata);
    metadata.is_remix = true;
    if (audioCondition === 'extend') {
      body.task = 'upload_extend';
      body.continue_clip_id = audioClipId;
      body.continue_at = toFiniteNumber(input.continueAt) ?? startSeconds ?? 0;
      body.continued_aligned_prompt = toNonEmptyString(input.continuedAlignedPrompt) || '';
      metadata.lyrics_updated = false;
    } else {
      body.task = 'cover';
      body.cover_clip_id = audioClipId;
      body.cover_start_s = startSeconds ?? null;
      body.cover_end_s = endSeconds ?? null;
    }
  }

  return body;
};

const maybeWaitForGeneratedClips = async (
  clipIds: string[],
  waitForResult: boolean,
  waitMs: number
): Promise<unknown> => {
  if (!waitForResult || clipIds.length === 0) return undefined;
  const deadline = Date.now() + (waitMs || 120_000);
  let feed: unknown;
  while (Date.now() < deadline) {
    await sleep(5_000);
    feed = await runSunoProxyRequest('POST', '/api/feed/v3', {
      filters: { ids: { clipIds, presence: 'True' } },
      limit: clipIds.length,
    });
    const clips = extractClips(feed);
    if (
      clips.length > 0 &&
      clips.every(clip =>
        ['complete', 'streaming'].includes(String((clip as JsonRecord)?.status || '').toLowerCase())
      )
    ) {
      break;
    }
  }
  return feed;
};

const generateSong = async (action: string, input: JsonRecord): Promise<GeneratedActionResult> => {
  let audioUpload: JsonRecord | undefined;
  let audioClipId =
    toNonEmptyString(input.audioClipId) ||
    toNonEmptyString(input.coverClipId) ||
    toNonEmptyString(input.continueClipId);
  if (!audioClipId && getFirstAudioPath(input)) {
    audioUpload = await uploadAudioClip({ ...input, initializeClip: true });
    audioClipId = toNonEmptyString(audioUpload.clipId);
    if (!audioClipId) throw new Error('Suno audio upload completed but did not produce a clip ID.');
  }

  const waitForResult = toBoolean(input.waitForResult) ?? false;
  const waitMs = Math.max(0, Math.min(180_000, Math.floor(toFiniteNumber(input.waitMs) || 0)));
  const data = await runSunoProxyRequest('POST', '/api/generate/v2-web/', buildGenerateBody(input, audioClipId));
  const clipIds = clipIdsFromGenerateResponse(data);
  const feed = await maybeWaitForGeneratedClips(clipIds, waitForResult, waitMs);

  return {
    success: true,
    action,
    appId: APP_ID,
    source: 'public_api_proxy',
    data,
    clipIds,
    ...(audioUpload ? { audioUpload } : {}),
    ...(audioClipId ? { audioClipId } : {}),
    ...(feed ? { feed } : {}),
  };
};

export const runSunoApiAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action;
  const input = context.input;

  if (action === 'api_check_billing') {
    const data = await runSunoProxyRequest('GET', '/api/billing/info/');
    return {
      success: true,
      action,
      appId: APP_ID,
      source: 'public_api_proxy',
      data,
      summary: summarizeBilling(data),
    };
  }

  if (action === 'api_list_songs') {
    const limit = Math.max(
      1,
      Math.min(25, Math.floor(toFiniteNumber(input.limit ?? input.maxResults) || 10))
    );
    const data = await runSunoProxyRequest('GET', '/api/feed/v2', undefined, { limit });
    return {
      success: true,
      action,
      appId: APP_ID,
      source: 'public_api_proxy',
      data,
      songs: extractClips(data),
    };
  }

  if (action === 'api_get_clip') {
    const clipId = toNonEmptyString(input.clipId) || toNonEmptyString(input.songId);
    if (!clipId) throw new Error('api_get_clip requires clipId or songId.');
    const data = await runSunoProxyRequest('GET', `/api/clip/${encodeURIComponent(clipId)}/`);
    return { success: true, action, appId: APP_ID, source: 'public_api_proxy', data };
  }

  if (action === 'api_proxy_request') {
    const method = (toNonEmptyString(input.method) || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'POST') {
      throw new Error('api_proxy_request only supports GET and POST.');
    }
    const proxyPath = toNonEmptyString(input.path);
    if (!proxyPath || !proxyPath.startsWith('/api/')) {
      throw new Error('api_proxy_request requires path starting with /api/.');
    }
    const body = method === 'POST' ? toRecord(input.body) : undefined;
    const query = toRecord(input.query);
    const data = await runSunoProxyRequest(
      method,
      proxyPath,
      body,
      Object.keys(query).length > 0 ? query : undefined
    );
    return { success: true, action, appId: APP_ID, source: 'public_api_proxy', data };
  }

  if (action === 'api_generate_lyrics') {
    const prompt = toNonEmptyString(input.prompt) || toNonEmptyString(input.lyricsPrompt);
    if (!prompt) throw new Error('api_generate_lyrics requires prompt.');
    const data = await runSunoProxyRequest('POST', '/api/generate/lyrics/', {
      prompt,
      mv: normalizeSunoModel(toNonEmptyString(input.model) || 'chirp-v4-5'),
    });
    return { success: true, action, appId: APP_ID, source: 'public_api_proxy', data };
  }

  if (action === 'api_upload_audio') {
    const audioUpload = await uploadAudioClip(input);
    return {
      success: true,
      action,
      appId: APP_ID,
      source: 'public_api_proxy',
      audioUpload,
      uploadId: audioUpload.uploadId,
      clipId: audioUpload.clipId,
    };
  }

  if (
    action === 'api_generate_song' ||
    action === 'api_generate_from_audio' ||
    action === 'api_cover_song' ||
    action === 'api_extend_song'
  ) {
    return generateSong(action, { ...input, action });
  }

  throw new Error(`Unsupported Suno API action "${action}".`);
};
