import { imageFileToDataUri, xaiProxyFetch } from '../../xai-proxy-client';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type XaiVideoAction =
  | 'xai_generate_video'
  | 'xai_image_to_video'
  | 'xai_reference_to_video'
  | 'xai_edit_video'
  | 'xai_extend_video'
  | 'xai_get_video_status';

const VIDEO_MODEL = 'grok-imagine-video';

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const toFiniteNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

const toBoolean = (value: unknown): boolean | undefined =>
  typeof value === 'boolean' ? value : undefined;

const getStringArray = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const values = value
    .map(entry => toNonEmptyString(entry))
    .filter((entry): entry is string => Boolean(entry));
  return values.length > 0 ? values : undefined;
};

const omitUndefined = (input: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));

const resolveImageSource = (imageUrl: unknown, filePath: unknown): string | undefined => {
  const url = toNonEmptyString(imageUrl);
  const path = toNonEmptyString(filePath);
  if (url && path) {
    throw new Error('Provide either image_url or image_file_path, not both.');
  }
  if (path) return imageFileToDataUri(path);
  return url;
};

const resolveReferenceImages = (input: Record<string, unknown>): Array<{ url: string }> | undefined => {
  const urls = getStringArray(input.reference_image_urls);
  const paths = getStringArray(input.reference_image_file_paths);
  if (urls && paths) {
    throw new Error('Provide either reference_image_urls or reference_image_file_paths, not both.');
  }
  const resolved = paths?.map(imageFileToDataUri) || urls;
  return resolved?.map(url => ({ url }));
};

const buildVideoBody = (input: Record<string, unknown>): Record<string, unknown> =>
  omitUndefined({
    model: toNonEmptyString(input.model) || VIDEO_MODEL,
    prompt: toNonEmptyString(input.prompt),
    duration: toFiniteNumber(input.duration),
    resolution: toNonEmptyString(input.resolution),
    aspect_ratio: toNonEmptyString(input.aspect_ratio),
    seed: toFiniteNumber(input.seed),
    respect_moderation: toBoolean(input.respect_moderation),
  });

const buildStartedResult = (
  action: XaiVideoAction,
  endpoint: string,
  data: unknown
): GeneratedActionResult => ({
  success: true,
  action,
  appId: 'xai',
  provider: 'xai',
  endpoint,
  data,
  request_id:
    data && typeof data === 'object' && 'request_id' in data
      ? (data as { request_id?: unknown }).request_id
      : undefined,
});

export const runXaiAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action as XaiVideoAction;
  const input = context.input;

  if (action === 'xai_get_video_status') {
    const requestId = toNonEmptyString(input.request_id ?? input.requestId);
    if (!requestId) throw new Error('request_id is required for xai_get_video_status.');
    const data = await xaiProxyFetch('GET', `/v1/videos/${encodeURIComponent(requestId)}`);
    return {
      success: true,
      action,
      appId: 'xai',
      provider: 'xai',
      request_id: requestId,
      data,
      status:
        data && typeof data === 'object' && 'status' in data
          ? (data as { status?: unknown }).status
          : undefined,
      video:
        data && typeof data === 'object' && 'video' in data
          ? (data as { video?: unknown }).video
          : undefined,
    };
  }

  const body = buildVideoBody(input);
  if (!body.prompt) {
    throw new Error('prompt is required for xAI video actions.');
  }

  if (action === 'xai_generate_video') {
    const data = await xaiProxyFetch('POST', '/v1/videos/generations', body);
    return buildStartedResult(action, '/v1/videos/generations', data);
  }

  if (action === 'xai_image_to_video') {
    const imageUrl = resolveImageSource(input.image_url ?? input.imageUrl, input.image_file_path ?? input.imageFilePath);
    if (!imageUrl) throw new Error('image_url or image_file_path is required for xai_image_to_video.');
    const data = await xaiProxyFetch('POST', '/v1/videos/generations', {
      ...body,
      image: { url: imageUrl },
    });
    return buildStartedResult(action, '/v1/videos/generations', data);
  }

  if (action === 'xai_reference_to_video') {
    const images = resolveReferenceImages(input);
    if (!images?.length) {
      throw new Error(
        'reference_image_urls or reference_image_file_paths is required for xai_reference_to_video.'
      );
    }
    const data = await xaiProxyFetch('POST', '/v1/videos/generations', {
      ...body,
      images,
    });
    return buildStartedResult(action, '/v1/videos/generations', data);
  }

  const videoUrl = toNonEmptyString(input.video_url ?? input.videoUrl);
  if (!videoUrl) {
    throw new Error('video_url is required for xAI video edit and extension actions.');
  }

  if (action === 'xai_edit_video') {
    const data = await xaiProxyFetch('POST', '/v1/videos/edits', {
      ...body,
      video: { url: videoUrl },
    });
    return buildStartedResult(action, '/v1/videos/edits', data);
  }

  const data = await xaiProxyFetch('POST', '/v1/videos/extensions', {
    ...body,
    video: { url: videoUrl },
  });
  return buildStartedResult(action, '/v1/videos/extensions', data);
};
