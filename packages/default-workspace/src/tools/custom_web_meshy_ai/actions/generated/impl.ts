import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import { imageFileToDataUri, meshyProxyFetchJson } from '../../meshy-proxy-client';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type MeshyAction =
  | 'login'
  | 'open_asset'
  | 'create_3d_from_text'
  | 'create_3d_from_image'
  | 'texture_with_images'
  | 'list_assets'
  | 'download_asset'
  | 'download_all_assets'
  | 'rig_humanoid'
  | 'meshy_check_balance'
  | 'meshy_text_to_image'
  | 'meshy_image_to_image'
  | 'meshy_text_to_3d'
  | 'meshy_image_to_3d'
  | 'meshy_text_to_3d_refine'
  | 'meshy_multi_image_to_3d'
  | 'meshy_remesh'
  | 'meshy_retexture'
  | 'meshy_rig'
  | 'meshy_animate'
  | 'meshy_get_task_status'
  | 'meshy_list_tasks'
  | 'meshy_cancel_task'
  | 'meshy_download_model'
  | 'meshy_list_models'
  | 'meshy_send_to_slicer'
  | 'meshy_analyze_printability'
  | 'meshy_repair_printability'
  | 'meshy_process_multicolor';

const MESHY_API_ACTIONS = new Set<MeshyAction>([
  'meshy_check_balance',
  'meshy_text_to_image',
  'meshy_image_to_image',
  'meshy_text_to_3d',
  'meshy_image_to_3d',
  'meshy_text_to_3d_refine',
  'meshy_multi_image_to_3d',
  'meshy_remesh',
  'meshy_retexture',
  'meshy_rig',
  'meshy_animate',
  'meshy_get_task_status',
  'meshy_list_tasks',
  'meshy_cancel_task',
  'meshy_download_model',
  'meshy_list_models',
  'meshy_send_to_slicer',
  'meshy_analyze_printability',
  'meshy_repair_printability',
  'meshy_process_multicolor',
]);

const MESHY_BASE_URL = 'https://app.meshy.ai';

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

const toBoolean = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  return undefined;
};

const toTabId = (value: unknown): string | number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  return /^\d+$/.test(text) ? Number(text) : text;
};

const toRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

const toOptionalRecord = (value: unknown): Record<string, unknown> | undefined => {
  const record = toRecord(value);
  return Object.keys(record).length > 0 ? record : undefined;
};

const omitUndefined = (value: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));

const getStringArray = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const items = value
    .map(item => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
};

const resolveImageSource = (imageUrl: unknown, filePath: unknown): string => {
  const url = toNonEmptyString(imageUrl);
  const localPath = toNonEmptyString(filePath);
  if (url && localPath) {
    throw new Error('Provide either image_url or file_path, not both.');
  }
  if (localPath) return imageFileToDataUri(localPath);
  if (url) return url;
  throw new Error('image_url or file_path is required.');
};

const TASK_ENDPOINTS: Record<string, string> = {
  'text-to-3d': '/openapi/v2/text-to-3d',
  'image-to-3d': '/openapi/v1/image-to-3d',
  'multi-image-to-3d': '/openapi/v1/multi-image-to-3d',
  remesh: '/openapi/v1/remesh',
  retexture: '/openapi/v1/retexture',
  rigging: '/openapi/v1/rigging',
  animation: '/openapi/v1/animations',
  'text-to-image': '/openapi/v1/text-to-image',
  'image-to-image': '/openapi/v1/image-to-image',
  'multi-color-print': '/openapi/v1/print/multi-color',
  'print-analyze': '/openapi/v1/print/analyze',
  'print-repair': '/openapi/v1/print/repair',
};

const getTaskEndpoint = (taskType: unknown): string => {
  const normalized = toNonEmptyString(taskType) || 'text-to-3d';
  const endpoint = TASK_ENDPOINTS[normalized];
  if (!endpoint) {
    throw new Error(`Unsupported Meshy task_type "${normalized}".`);
  }
  return endpoint;
};

const buildTaskCreatedResult = (
  action: MeshyAction,
  taskType: string,
  response: unknown
): GeneratedActionResult => {
  const payload = toRecord(response);
  const taskId = toNonEmptyString(payload.result) || toNonEmptyString(payload.task_id);
  return {
    success: true,
    action,
    task_id: taskId,
    task_type: taskType,
    status: taskId ? 'PENDING' : undefined,
    appId: 'meshy_ai',
    data: {
      task_id: taskId,
      task_type: taskType,
      raw: response,
    },
  };
};

const requireOneSource = (input: Record<string, unknown>): { inputTaskId?: string; modelUrl?: string } => {
  const inputTaskId = toNonEmptyString(input.input_task_id);
  const modelUrl = toNonEmptyString(input.model_url);
  if (inputTaskId && modelUrl) {
    throw new Error('Provide either input_task_id or model_url, not both.');
  }
  if (!inputTaskId && !modelUrl) {
    throw new Error('input_task_id or model_url is required.');
  }
  return { inputTaskId, modelUrl };
};

const runMeshyApiAction = async (
  context: GeneratedActionContext,
  action: MeshyAction
): Promise<GeneratedActionResult> => {
  const input = context.input;
  if (action === 'meshy_check_balance') {
    const data = await meshyProxyFetchJson('GET', '/openapi/v1/balance');
    return { success: true, action, appId: 'meshy_ai', data };
  }

  if (action === 'meshy_text_to_image') {
    const body = omitUndefined({
      ai_model: toNonEmptyString(input.ai_model) || 'nano-banana',
      prompt: toNonEmptyString(input.prompt),
      generate_multi_view: toBoolean(input.generate_multi_view),
      pose_mode: toNonEmptyString(input.pose_mode),
      aspect_ratio: toNonEmptyString(input.aspect_ratio) || '1:1',
    });
    if (!body.prompt) throw new Error('prompt is required for meshy_text_to_image.');
    const response = await meshyProxyFetchJson('POST', '/openapi/v1/text-to-image', body);
    return buildTaskCreatedResult(action, 'text-to-image', response);
  }

  if (action === 'meshy_image_to_image') {
    const referenceFilePaths = getStringArray(input.reference_file_paths);
    const referenceImageUrls = getStringArray(input.reference_image_urls);
    if (referenceFilePaths && referenceImageUrls) {
      throw new Error('Provide either reference_file_paths or reference_image_urls, not both.');
    }
    const resolvedUrls = referenceFilePaths?.map(imageFileToDataUri) || referenceImageUrls;
    if (!resolvedUrls?.length) {
      throw new Error('reference_file_paths or reference_image_urls is required.');
    }
    const body = omitUndefined({
      ai_model: toNonEmptyString(input.ai_model) || 'nano-banana',
      prompt: toNonEmptyString(input.prompt),
      reference_image_urls: resolvedUrls,
      generate_multi_view: toBoolean(input.generate_multi_view),
    });
    if (!body.prompt) throw new Error('prompt is required for meshy_image_to_image.');
    const response = await meshyProxyFetchJson('POST', '/openapi/v1/image-to-image', body);
    return buildTaskCreatedResult(action, 'image-to-image', response);
  }

  if (action === 'meshy_text_to_3d') {
    const body = omitUndefined({
      mode: 'preview',
      prompt: toNonEmptyString(input.prompt),
      ai_model: toNonEmptyString(input.ai_model) || 'latest',
      model_type: toNonEmptyString(input.model_type),
      topology: toNonEmptyString(input.topology),
      target_polycount: toFiniteNumber(input.target_polycount),
      symmetry_mode: toNonEmptyString(input.symmetry_mode),
      should_remesh: toBoolean(input.should_remesh),
      pose_mode: toNonEmptyString(input.pose_mode),
      target_formats: getStringArray(input.target_formats),
      auto_size: toBoolean(input.auto_size),
      origin_at: toNonEmptyString(input.origin_at),
      moderation: false,
    });
    if (!body.prompt) throw new Error('prompt is required for meshy_text_to_3d.');
    const response = await meshyProxyFetchJson('POST', '/openapi/v2/text-to-3d', body);
    return buildTaskCreatedResult(action, 'text-to-3d', response);
  }

  if (action === 'meshy_image_to_3d') {
    const body = omitUndefined({
      image_url: resolveImageSource(input.image_url ?? input.imageUrl, input.file_path ?? input.imageFilePath),
      ai_model: toNonEmptyString(input.ai_model) || 'latest',
      model_type: toNonEmptyString(input.model_type),
      pose_mode: toNonEmptyString(input.pose_mode),
      enable_pbr: toBoolean(input.enable_pbr) ?? false,
      topology: toNonEmptyString(input.topology),
      target_polycount: toFiniteNumber(input.target_polycount),
      should_remesh: toBoolean(input.should_remesh),
      symmetry_mode: toNonEmptyString(input.symmetry_mode),
      should_texture: toBoolean(input.should_texture),
      texture_prompt: toNonEmptyString(input.texture_prompt),
      texture_image_url: toNonEmptyString(input.texture_image_url),
      image_enhancement: toBoolean(input.image_enhancement),
      remove_lighting: toBoolean(input.remove_lighting),
      save_pre_remeshed_model: toBoolean(input.save_pre_remeshed_model),
      target_formats: getStringArray(input.target_formats),
      auto_size: toBoolean(input.auto_size),
      origin_at: toNonEmptyString(input.origin_at),
      moderation: false,
    });
    const response = await meshyProxyFetchJson('POST', '/openapi/v1/image-to-3d', body);
    return buildTaskCreatedResult(action, 'image-to-3d', response);
  }

  if (action === 'meshy_text_to_3d_refine') {
    const body = omitUndefined({
      mode: 'refine',
      preview_task_id: toNonEmptyString(input.preview_task_id),
      enable_pbr: toBoolean(input.enable_pbr) ?? false,
      texture_prompt: toNonEmptyString(input.texture_prompt),
      texture_image_url: toNonEmptyString(input.texture_image_url),
      ai_model: toNonEmptyString(input.ai_model) || 'latest',
      remove_lighting: toBoolean(input.remove_lighting),
      target_formats: getStringArray(input.target_formats),
      auto_size: toBoolean(input.auto_size),
      origin_at: toNonEmptyString(input.origin_at),
    });
    if (!body.preview_task_id) {
      throw new Error('preview_task_id is required for meshy_text_to_3d_refine.');
    }
    const response = await meshyProxyFetchJson('POST', '/openapi/v2/text-to-3d', body);
    return buildTaskCreatedResult(action, 'text-to-3d', response);
  }

  if (action === 'meshy_multi_image_to_3d') {
    const filePaths = getStringArray(input.file_paths);
    const imageUrls = getStringArray(input.image_urls);
    if (filePaths && imageUrls) throw new Error('Provide either file_paths or image_urls, not both.');
    const resolvedUrls = filePaths?.map(imageFileToDataUri) || imageUrls;
    if (!resolvedUrls?.length) throw new Error('file_paths or image_urls is required.');
    const body = omitUndefined({
      image_urls: resolvedUrls,
      ai_model: toNonEmptyString(input.ai_model) || 'latest',
      model_type: toNonEmptyString(input.model_type),
      pose_mode: toNonEmptyString(input.pose_mode),
      enable_pbr: toBoolean(input.enable_pbr) ?? false,
      topology: toNonEmptyString(input.topology),
      target_polycount: toFiniteNumber(input.target_polycount),
      should_remesh: toBoolean(input.should_remesh),
      symmetry_mode: toNonEmptyString(input.symmetry_mode),
      should_texture: toBoolean(input.should_texture),
      texture_prompt: toNonEmptyString(input.texture_prompt),
      texture_image_url: toNonEmptyString(input.texture_image_url),
      image_enhancement: toBoolean(input.image_enhancement),
      remove_lighting: toBoolean(input.remove_lighting),
      save_pre_remeshed_model: toBoolean(input.save_pre_remeshed_model),
      target_formats: getStringArray(input.target_formats),
      auto_size: toBoolean(input.auto_size),
      origin_at: toNonEmptyString(input.origin_at),
      moderation: false,
    });
    const response = await meshyProxyFetchJson('POST', '/openapi/v1/multi-image-to-3d', body);
    return buildTaskCreatedResult(action, 'multi-image-to-3d', response);
  }

  if (action === 'meshy_remesh') {
    const source = requireOneSource(input);
    const body = omitUndefined({
      input_task_id: source.inputTaskId,
      model_url: source.modelUrl,
      target_formats: getStringArray(input.target_formats),
      topology: toNonEmptyString(input.topology),
      target_polycount: toFiniteNumber(input.target_polycount),
      resize_height: toFiniteNumber(input.resize_height),
      auto_size: toBoolean(input.auto_size),
      origin_at: toNonEmptyString(input.origin_at),
      convert_format_only: toBoolean(input.convert_format_only),
    });
    const response = await meshyProxyFetchJson('POST', '/openapi/v1/remesh', body);
    return buildTaskCreatedResult(action, 'remesh', response);
  }

  if (action === 'meshy_retexture') {
    const source = requireOneSource(input);
    const body = omitUndefined({
      input_task_id: source.inputTaskId,
      model_url: source.modelUrl,
      text_style_prompt: toNonEmptyString(input.text_style_prompt),
      image_style_url: toNonEmptyString(input.image_style_url),
      ai_model: toNonEmptyString(input.ai_model) || 'latest',
      enable_original_uv: toBoolean(input.enable_original_uv) ?? true,
      enable_pbr: toBoolean(input.enable_pbr) ?? false,
      remove_lighting: toBoolean(input.remove_lighting),
      target_formats: getStringArray(input.target_formats),
    });
    if (!body.text_style_prompt && !body.image_style_url) {
      throw new Error('text_style_prompt or image_style_url is required for meshy_retexture.');
    }
    const response = await meshyProxyFetchJson('POST', '/openapi/v1/retexture', body);
    return buildTaskCreatedResult(action, 'retexture', response);
  }

  if (action === 'meshy_rig') {
    const source = requireOneSource(input);
    const body = omitUndefined({
      input_task_id: source.inputTaskId,
      model_url: source.modelUrl,
      height_meters: toFiniteNumber(input.height_meters),
      texture_image_url: toNonEmptyString(input.texture_image_url),
    });
    const response = await meshyProxyFetchJson('POST', '/openapi/v1/rigging', body);
    return buildTaskCreatedResult(action, 'rigging', response);
  }

  if (action === 'meshy_animate') {
    const body = omitUndefined({
      rig_task_id: toNonEmptyString(input.rig_task_id),
      action_id: toNonEmptyString(input.action_id),
      post_process: toOptionalRecord(input.post_process),
    });
    if (!body.rig_task_id || !body.action_id) {
      throw new Error('rig_task_id and action_id are required for meshy_animate.');
    }
    const response = await meshyProxyFetchJson('POST', '/openapi/v1/animations', body);
    return buildTaskCreatedResult(action, 'animation', response);
  }

  if (action === 'meshy_get_task_status') {
    const taskId = toNonEmptyString(input.task_id ?? input.taskId);
    if (!taskId) throw new Error('task_id is required for meshy_get_task_status.');
    const endpoint = getTaskEndpoint(input.task_type);
    const data = await meshyProxyFetchJson('GET', `${endpoint}/${taskId}`);
    return { success: true, action, appId: 'meshy_ai', task_id: taskId, data };
  }

  if (action === 'meshy_list_tasks') {
    const endpoint = getTaskEndpoint(input.task_type);
    const data = await meshyProxyFetchJson('GET', endpoint, undefined, {
      page_size: toFiniteNumber(input.limit) || 20,
      page_num:
        Math.floor((toFiniteNumber(input.offset) || 0) / Math.max(1, toFiniteNumber(input.limit) || 20)) + 1,
      sort_by: toNonEmptyString(input.sort_by) || '-created_at',
      status: toNonEmptyString(input.status),
      phase: toNonEmptyString(input.phase),
    });
    return { success: true, action, appId: 'meshy_ai', data };
  }

  if (action === 'meshy_list_models') {
    const limit = Math.max(1, Math.min(100, Math.floor(toFiniteNumber(input.limit) || 20)));
    const offset = Math.max(0, Math.floor(toFiniteNumber(input.offset) || 0));
    const data = await meshyProxyFetchJson('GET', '/openapi/v2/text-to-3d', undefined, {
      status: 'SUCCEEDED',
      page_size: limit,
      page_num: Math.floor(offset / limit) + 1,
    });
    const filter = toNonEmptyString(input.filter) || 'all';
    const tasks = Array.isArray(data) ? data.map(item => toRecord(item)) : [];
    const models = tasks
      .filter(task => task.model_urls)
      .filter(task => {
        if (filter === 'published') return Boolean(task.is_published);
        if (filter === 'private') return !task.is_published;
        return true;
      })
      .map(task => ({
        id: task.id,
        name: task.name || task.prompt || 'Untitled Model',
        thumbnail_url: task.thumbnail_url || '',
        created_at: task.created_at,
        vertex_count: task.vertex_count,
        face_count: task.face_count,
        is_published: Boolean(task.is_published),
      }));
    return {
      success: true,
      action,
      appId: 'meshy_ai',
      data: {
        page_count: models.length,
        offset,
        models,
        has_more: tasks.length >= limit,
        next_offset: tasks.length >= limit ? offset + tasks.length : undefined,
      },
    };
  }

  if (action === 'meshy_download_model') {
    const taskId = toNonEmptyString(input.task_id ?? input.taskId);
    if (!taskId) throw new Error('task_id is required for meshy_download_model.');
    const taskType = toNonEmptyString(input.task_type) || 'text-to-3d';
    const format = toNonEmptyString(input.format) || 'glb';
    const endpoint = getTaskEndpoint(taskType);
    const data = toRecord(await meshyProxyFetchJson('GET', `${endpoint}/${taskId}`));
    const modelUrls = toRecord(data.model_urls);
    const sourceUrl = toNonEmptyString(modelUrls[format]) || toNonEmptyString(modelUrls.glb);
    if (!sourceUrl) {
      throw new Error(`No ${format} model URL is available for task ${taskId}.`);
    }
    return {
      success: true,
      action,
      appId: 'meshy_ai',
      task_id: taskId,
      data: {
        task_id: taskId,
        task_type: taskType,
        format,
        sourceUrl,
        model_urls: modelUrls,
        include_textures: toBoolean(input.include_textures) ?? true,
      },
    };
  }

  if (action === 'meshy_send_to_slicer') {
    const modelUrl = toNonEmptyString(input.model_url);
    if (!modelUrl) throw new Error('model_url is required for meshy_send_to_slicer.');
    const fileName = toNonEmptyString(input.file_name) || 'meshy_model.3mf';
    return {
      success: true,
      action,
      appId: 'meshy_ai',
      data: {
        detected_slicers: [],
        recommended_slicer: null,
        model_url: modelUrl,
        file_name: fileName,
        is_multicolor: toBoolean(input.is_multicolor) ?? false,
        message:
          'No local slicer detection is available from the custom web tool sandbox; use the returned model_url with an installed slicer.',
      },
    };
  }

  if (
    action === 'meshy_analyze_printability' ||
    action === 'meshy_repair_printability' ||
    action === 'meshy_process_multicolor'
  ) {
    const source = requireOneSource(input);
    const endpoint =
      action === 'meshy_analyze_printability'
        ? '/openapi/v1/print/analyze'
        : action === 'meshy_repair_printability'
          ? '/openapi/v1/print/repair'
          : '/openapi/v1/print/multi-color';
    const taskType =
      action === 'meshy_analyze_printability'
        ? 'print-analyze'
        : action === 'meshy_repair_printability'
          ? 'print-repair'
          : 'multi-color-print';
    const body = omitUndefined({
      input_task_id: source.inputTaskId,
      model_url: source.modelUrl,
      max_colors: toFiniteNumber(input.max_colors),
      max_depth: toFiniteNumber(input.max_depth),
    });
    const response = await meshyProxyFetchJson('POST', endpoint, body);
    return buildTaskCreatedResult(action, taskType, response);
  }

  const taskId = toNonEmptyString(input.task_id ?? input.taskId);
  if (!taskId) throw new Error('task_id is required for meshy_cancel_task.');
  const endpoint = getTaskEndpoint(input.task_type);
  await meshyProxyFetchJson('DELETE', `${endpoint}/${taskId}`);
  return {
    success: true,
    action,
    appId: 'meshy_ai',
    task_id: taskId,
    data: { task_id: taskId, canceled: true },
  };
};

const parsePayload = (result: any): any =>
  result?.returnValue ?? result?.structuredResponse?.result ?? result?.result ?? result;

const browserCall = async (
  action: string,
  args: Record<string, unknown>,
  reason: string,
  timeoutMs = 40_000
): Promise<any> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action, ...args },
    reason,
    timeoutMs,
    hiddenFromConversation: true,
  });
  return unwrapToolResult(response) || {};
};

const MESHY_TASK_ID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i;

const normalizeAssetUrl = (
  assetUrl: string | undefined,
  taskId: string | undefined
): string | undefined => {
  if (assetUrl) {
    try {
      const parsed = new URL(assetUrl);
      if (/^https?:$/i.test(parsed.protocol)) {
        return parsed.toString();
      }
    } catch {
      // ignore
    }
    if (assetUrl.startsWith('/')) {
      return `${MESHY_BASE_URL}${assetUrl}`;
    }
    if (MESHY_TASK_ID_RE.test(assetUrl)) {
      const match = assetUrl.match(MESHY_TASK_ID_RE)?.[0];
      if (match) return `${MESHY_BASE_URL}/task/${match.toLowerCase()}`;
    }
  }
  if (taskId && MESHY_TASK_ID_RE.test(taskId)) {
    const match = taskId.match(MESHY_TASK_ID_RE)?.[0];
    if (match) return `${MESHY_BASE_URL}/task/${match.toLowerCase()}`;
  }
  return undefined;
};

const resolveActionTarget = (
  action: MeshyAction,
  input: Record<string, unknown>
): { url: string; assetUrl?: string; taskId?: string } => {
  const taskId = toNonEmptyString(input.task_id ?? input.taskId);
  const assetUrl = normalizeAssetUrl(toNonEmptyString(input.assetUrl), taskId);

  if (action === 'login') {
    return { url: `${MESHY_BASE_URL}/login`, assetUrl, taskId };
  }
  if (action === 'list_assets' || action === 'download_all_assets') {
    return { url: `${MESHY_BASE_URL}/library`, assetUrl, taskId };
  }
  if (action === 'create_3d_from_text') {
    return { url: `${MESHY_BASE_URL}/workspace/text-to-3d`, assetUrl, taskId };
  }
  if (action === 'create_3d_from_image') {
    return { url: `${MESHY_BASE_URL}/workspace/image-to-3d`, assetUrl, taskId };
  }
  if (action === 'open_asset') {
    if (!assetUrl) {
      throw new Error('assetUrl or task_id is required for open_asset.');
    }
    return { url: assetUrl, assetUrl, taskId };
  }
  if (action === 'download_asset') {
    return { url: assetUrl || `${MESHY_BASE_URL}/library`, assetUrl, taskId };
  }
  if (action === 'texture_with_images') {
    return { url: assetUrl || `${MESHY_BASE_URL}/workspace/texture`, assetUrl, taskId };
  }
  return { url: assetUrl || `${MESHY_BASE_URL}/workspace/rig`, assetUrl, taskId };
};

const navigateToTab = async (
  context: GeneratedActionContext,
  url: string
): Promise<{
  tabId: string;
  url?: string;
  title?: string;
  capturePath?: string;
  screenshotPath?: string;
}> => {
  const navResult = await browserCall(
    'navigate',
    {
      openInNewTab: true,
      ...(toNonEmptyString(context.input.browserType)
        ? { browserType: toNonEmptyString(context.input.browserType) }
        : {}),
      ...(toFiniteNumber(context.input.displayNumber) !== undefined
        ? { displayNumber: toFiniteNumber(context.input.displayNumber) }
        : {}),
      openInBackground: true,
      background: true,
      active: false,
      url,
    },
    `${context.toolId}:${context.action}:navigate`,
    45_000
  );

  const resolvedTabId = toTabId(navResult?.tabId);
  if (resolvedTabId === undefined) {
    throw new Error('Meshy tool could not resolve a browser tabId.');
  }

  return {
    tabId: String(resolvedTabId),
    url: toNonEmptyString(navResult?.url),
    title: toNonEmptyString(navResult?.title),
    capturePath: toNonEmptyString(navResult?.capturePath),
    screenshotPath: toNonEmptyString(navResult?.screenshotPath),
  };
};

const detectLoginState = async (
  tabId: string
): Promise<{ loginRequired: boolean; loginOk: boolean }> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        const text = normalize(document.body?.innerText || '');
        const hasSignInButton = Array.from(document.querySelectorAll('a, button')).some(el => {
          const value = normalize(el.textContent || el.getAttribute('aria-label') || '');
          return value.includes('sign in') || value.includes('log in');
        });
        const accountInput = document.querySelector('input[type="email"], input[name="identifier"]');
        const loginRequired = Boolean(
          accountInput ||
          hasSignInButton ||
          text.includes('sign in') ||
          text.includes('log in') ||
          text.includes('continue with google')
        );
        return { loginRequired, loginOk: !loginRequired };
      })()`,
      timeout: 8_000,
    },
    'custom_web_meshy_ai:detect_login_state',
    10_000
  ).catch(() => ({}));

  const payload = toRecord(parsePayload(response));
  const loginRequired = toBoolean(payload.loginRequired) ?? false;
  const loginOk = toBoolean(payload.loginOk) ?? !loginRequired;
  return { loginRequired, loginOk };
};

const extractAssets = async (
  tabId: string,
  maxResults: number
): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
        const max = ${Math.max(1, Math.min(maxResults, 200))};
        const seen = new Set();
        const assets = [];
        const links = Array.from(document.querySelectorAll('a[href]'));

        for (const link of links) {
          if (assets.length >= max) break;
          const href = String(link.href || '');
          if (!href || !/app\\.meshy\\.ai/i.test(href)) continue;
          if (!/\\/task\\//i.test(href)) continue;
          const url = href.split('#')[0];
          if (seen.has(url)) continue;
          seen.add(url);

          const title = normalize(link.textContent || link.getAttribute('aria-label') || '');
          const card = link.closest('article, li, div');
          const subtitle = normalize(card?.querySelector('p, small, [class*="subtitle"], [class*="meta"]')?.textContent || '');

          assets.push({
            kind: 'asset',
            title: title || subtitle || 'Meshy asset',
            subtitle: subtitle || undefined,
            url
          });
        }
        return assets;
      })()`,
      timeout: 10_000,
    },
    'custom_web_meshy_ai:extract_assets',
    12_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

const attemptPromptDraft = async (
  tabId: string,
  prompt: string
): Promise<{ promptSet: boolean; fieldType?: string }> => {
  if (!prompt.trim()) return { promptSet: false };

  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const prompt = ${JSON.stringify(prompt)};
        const candidates = [
          'textarea',
          'div[contenteditable="true"]',
          '[role="textbox"][contenteditable="true"]',
          'input[type="text"]'
        ];
        let field = null;
        for (const selector of candidates) {
          const match = document.querySelector(selector);
          if (match instanceof HTMLElement) {
            field = match;
            break;
          }
        }
        if (!field) return { promptSet: false };

        field.focus();
        const selector =
          field instanceof HTMLTextAreaElement
            ? 'textarea'
            : field instanceof HTMLInputElement
              ? 'input[type="text"]'
              : field.getAttribute('role') === 'textbox'
                ? '[role="textbox"][contenteditable="true"]'
                : 'div[contenteditable="true"]';
        return {
          promptSet: false,
          selector,
          fieldType: field instanceof HTMLElement ? field.tagName.toLowerCase() : 'unknown',
        };
      })()`,
      timeout: 10_000,
    },
    'custom_web_meshy_ai:attempt_prompt_draft',
    12_000
  ).catch(() => ({}));

  const payload = toRecord(parsePayload(response));
  const selector = toNonEmptyString(payload.selector);
  if (!selector) {
    return {
      promptSet: false,
      fieldType: toNonEmptyString(payload.fieldType),
    };
  }
  try {
    await browserCall(
      'type_text',
      {
        tabId,
        selector,
        visibleOnly: true,
        clear: true,
        text: prompt,
        submit: false,
      },
      'custom_web_meshy_ai:attempt_prompt_draft:type_text',
      12_000
    );
    return {
      promptSet: true,
      fieldType: toNonEmptyString(payload.fieldType),
    };
  } catch {
    return {
      promptSet: false,
      fieldType: toNonEmptyString(payload.fieldType),
    };
  }
};

const extractDownloadLinks = async (tabId: string): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
        const links = [];
        const seen = new Set();
        for (const anchor of Array.from(document.querySelectorAll('a[href]'))) {
          const href = String(anchor.href || '');
          if (!href) continue;
          if (!/\\.(glb|fbx|obj|usdz|stl|blend)(\\?|$)/i.test(href)) continue;
          const key = href.split('#')[0];
          if (seen.has(key)) continue;
          seen.add(key);
          const format = (href.match(/\\.(glb|fbx|obj|usdz|stl|blend)(\\?|$)/i)?.[1] || '').toLowerCase();
          links.push({
            url: key,
            format,
            label: normalize(anchor.textContent || anchor.getAttribute('aria-label') || format.toUpperCase())
          });
        }
        return links;
      })()`,
      timeout: 10_000,
    },
    'custom_web_meshy_ai:extract_download_links',
    12_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

const pickPreferredDownload = (
  links: Array<Record<string, unknown>>,
  preferredFormat: string
): Record<string, unknown> | null => {
  const format = preferredFormat.trim().toLowerCase();
  if (!format) return links[0] || null;
  const exact = links.find(link => toNonEmptyString(link.format)?.toLowerCase() === format);
  return exact || links[0] || null;
};

const resolveTexturingCreatedUrl = async (
  tabId: string
): Promise<{ createdUrl?: string; source: 'created_url' | 'library_snapshot' | 'unresolved' }> => {
  const links = await extractAssets(tabId, 10);
  const url = toNonEmptyString(links[0]?.url);
  if (url) {
    return { createdUrl: url, source: 'library_snapshot' };
  }
  return { createdUrl: undefined, source: 'unresolved' };
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action as MeshyAction;
  if (MESHY_API_ACTIONS.has(action)) {
    return runMeshyApiAction(context, action);
  }

  const target = resolveActionTarget(action, context.input);
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined ? 900 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));

  const nav = await navigateToTab(context, target.url);
  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const loginState = await detectLoginState(nav.tabId);
  const prompt = toNonEmptyString(context.input.prompt);
  const mode = toNonEmptyString(context.input.mode) || 'start';
  const output: Record<string, unknown> = {
    success: true,
    action,
    url: nav.url ?? target.url,
    title: nav.title,
    tabId: nav.tabId,
    appId: 'meshy_ai',
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    needsUserAction: loginState.loginRequired && action === 'login',
    reason: loginState.loginRequired && action === 'login' ? 'complete_login' : undefined,
    loginRequired: loginState.loginRequired,
    data: {
      loginOk: loginState.loginOk,
      mode,
    },
  };

  if (action === 'login') {
    return output;
  }

  if (action === 'list_assets') {
    const maxResultsRaw = toFiniteNumber(context.input.limit ?? context.input.maxResults);
    const maxResults =
      maxResultsRaw === undefined ? 24 : Math.max(1, Math.min(200, Math.floor(maxResultsRaw)));
    output.data = {
      ...toRecord(output.data),
      assets: await extractAssets(nav.tabId, maxResults),
    };
    return output;
  }

  if (action === 'download_all_assets') {
    const maxResultsRaw = toFiniteNumber(context.input.limit ?? context.input.maxResults);
    const maxResults =
      maxResultsRaw === undefined ? 50 : Math.max(1, Math.min(200, Math.floor(maxResultsRaw)));
    output.data = {
      ...toRecord(output.data),
      assets: await extractAssets(nav.tabId, maxResults),
    };
    return output;
  }

  if (action === 'open_asset') {
    output.data = {
      ...toRecord(output.data),
      assetUrl: target.assetUrl ?? target.url,
      task_id: target.taskId,
    };
    return output;
  }

  if (action === 'download_asset') {
    const format = toNonEmptyString(context.input.format) || 'glb';
    const links = await extractDownloadLinks(nav.tabId);
    const picked = pickPreferredDownload(links, format);
    output.data = {
      ...toRecord(output.data),
      format,
      links,
      downloaded: picked
        ? {
            filePath: null,
            sourceUrl: toNonEmptyString(picked.url),
            format: toNonEmptyString(picked.format),
          }
        : null,
    };
    return output;
  }

  if (
    action === 'create_3d_from_text' ||
    action === 'create_3d_from_image' ||
    action === 'rig_humanoid'
  ) {
    const promptResult = prompt
      ? await attemptPromptDraft(nav.tabId, prompt)
      : { promptSet: false };
    output.data = {
      ...toRecord(output.data),
      prompt: prompt || undefined,
      promptSet: promptResult.promptSet,
      promptFieldType: promptResult.fieldType,
      createdUrl: toNonEmptyString(target.assetUrl) || undefined,
      downloaded: null,
    };
    return output;
  }

  const texturePromptResult = prompt
    ? await attemptPromptDraft(nav.tabId, prompt)
    : { promptSet: false };
  const created = await resolveTexturingCreatedUrl(nav.tabId);
  const awaitMode = mode.toLowerCase() === 'await';
  if (awaitMode && !created.createdUrl) {
    throw new Error(
      'Could not resolve the created Meshy task ID for texturing. Refusing to download an unrelated latest asset.'
    );
  }

  output.data = {
    ...toRecord(output.data),
    prompt: prompt || undefined,
    promptSet: texturePromptResult.promptSet,
    promptFieldType: texturePromptResult.fieldType,
    createdUrl: created.createdUrl,
    taskResolution: created.source,
    downloaded: null,
  };
  return output;
};
