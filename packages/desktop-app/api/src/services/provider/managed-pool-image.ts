import { randomUUID } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { CallToolResult } from '@aglit-ai/types';
import type { FileStorageManager } from '../core/file-storage-manager';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { aglitAccountPoolConnections, AGLIT_ACCOUNT_POOL_CONNECTION_ID } from './aglit-account-pool-connection';
import { admitCodexConnectorCall } from './codex-connector-admission';
import { CODEX_IMAGE_TOOL } from './codex-native-lifecycle-hooks';
import { currentModelOwner, userModelConnections } from './user-model-connections';

export const managedImageTool = {
  type: 'function', name: 'imagegen',
  description: 'Generate an image or edit a reference through this chat’s model account pool. For edits supply the original image in this chat. ' +
    'The model redraws the whole picture, so for a local edit (move, remove or add something) also give change_area: ' +
    'every original pixel outside it is kept exactly and the result keeps the original size. Returns a preview and the full PNG path. Inspect before sharing.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['prompt'],
    properties: {
      prompt: { type: 'string', minLength: 1, maxLength: 12000 },
      reference_path: { type: 'string', description: 'PNG, JPEG or WebP in this session’s attachments, uploads or proofs folder. Omit to generate a new image.' },
      change_area: {
        type: 'object', additionalProperties: false, required: ['left', 'top', 'right', 'bottom'],
        description: 'With reference_path: the one rectangle that may change, as fractions of the original width and height (0 to 1). ' +
          'Cover where things are now and where they should end up. Omit only when the whole picture should change.',
        properties: {
          left: { type: 'number', minimum: 0, maximum: 1 }, top: { type: 'number', minimum: 0, maximum: 1 },
          right: { type: 'number', minimum: 0, maximum: 1 }, bottom: { type: 'number', minimum: 0, maximum: 1 },
        },
      },
      x_aglit_ai_risk_score: { type: 'integer', minimum: 0, maximum: 100 },
      x_aglit_ai_tool_reason: { type: 'string' },
    },
  },
};

const maxImage = 12 * 1024 * 1024;
const pixels = 32_000_000;
async function readReference(root: string, value: string) {
  const file = path.resolve(root, value);
  const parts = path.relative(root, file).split(path.sep);
  if (!['attachments', 'uploads', 'proofs'].includes(parts[0]) || !/\.(png|jpe?g|webp)$/i.test(file) ||
      await fs.realpath(file) !== file) throw Error('Choose an original image attached to this chat.');
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await handle.stat();
    const named = await fs.lstat(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== named.dev || stat.ino !== named.ino ||
        stat.size < 1 || stat.size > maxImage || await fs.realpath(file) !== file)
      throw Error('Original session image required (up to 12 MiB).');
    const bytes = await handle.readFile();
    if (bytes.length !== stat.size) throw Error('Reference image changed.');
    const image = sharp(bytes, { limitInputPixels: pixels });
    const info = await image.metadata();
    if (!['png', 'jpeg', 'webp'].includes(info.format ?? '') || (info.pages ?? 1) !== 1)
      throw Error('Choose one still PNG, JPEG or WebP image.');
    // Submit only rendered pixels. Do not forward a path, EXIF, or trailing file data.
    const png = await image.rotate().png().toBuffer();
    if (png.length > maxImage) throw Error('The rendered reference exceeds 12 MiB.');
    return { png, url: 'data:image/png;base64,' + png.toString('base64') };
  } finally { await handle.close(); }
}

async function imageResult(response: Response): Promise<Buffer> {
  if (!response.ok || !response.body) throw Error('Pool image request failed (HTTP ' + response.status + ').');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if ((total += value.byteLength) > 24 * 1024 * 1024) throw Error('Image response too large.');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  let result: { status?: string; output?: Array<{ type?: string; result?: string; status?: string }> };
  try { result = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Error('Invalid image response from the model account pool.'); }
  const item = Array.isArray(result?.output) && result.output.find(value => value?.type === 'image_generation_call');
  if (!item || result.status !== 'completed' || item.status !== 'completed' ||
      typeof item.result !== 'string' || !item.result || item.result.length > maxImage * 4 / 3 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(item.result))
    throw Error('The selected pool model did not return a completed image.');
  const image = sharp(Buffer.from(item.result, 'base64'), { limitInputPixels: pixels });
  if ((await image.metadata()).format !== 'png') throw Error('Expected a PNG from the pool.');
  return image.png().toBuffer();
}

type Area = { left: number; top: number; right: number; bottom: number };
function changeArea(value: unknown): Area | undefined {
  if (value === undefined) return undefined;
  const area = value as Record<string, unknown>;
  const keys = ['left', 'top', 'right', 'bottom'];
  if (!area || typeof area !== 'object' || Array.isArray(area) || Object.keys(area).some(key => !keys.includes(key)) ||
      keys.some(key => typeof area[key] !== 'number' || !Number.isFinite(area[key]) || (area[key] as number) < 0 || (area[key] as number) > 1))
    throw Error('change_area needs left, top, right and bottom between 0 and 1.');
  const result = area as Area;
  if (result.right - result.left < 0.01 || result.bottom - result.top < 0.01)
    throw Error('change_area must have right greater than left and bottom greater than top.');
  return result;
}

// Keep the original outside the requested area. The pool model redraws every
// pixel of an edit, so without this fur, faces and text drift across the photo.
async function keepOutside(original: Buffer, edited: Buffer, area: Area): Promise<Buffer> {
  const { data: source, info } = await sharp(original).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const changed = await sharp(edited).resize(width, height, { fit: 'fill' }).removeAlpha().raw().toBuffer();
  const feather = Math.max(2, Math.round(Math.min(width, height) * 0.02));
  const left = area.left * width, right = area.right * width, top = area.top * height, bottom = area.bottom * height;
  const output = Buffer.alloc(source.length);
  for (let y = 0; y < height; y++) {
    const dy = Math.max(top - y, y - bottom, 0);
    for (let x = 0; x < width; x++) {
      const distance = Math.hypot(Math.max(left - x, x - right, 0), dy);
      const weight = distance >= feather ? 0 : 1 - distance / feather;
      for (let channel = 0, index = (y * width + x) * 3; channel < 3; channel++, index++)
        output[index] = Math.round(changed[index] * weight + source[index] * (1 - weight));
    }
  }
  return sharp(output, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

export async function createManagedImageTool(storage: FileStorageManager, employeeId: string, sessionId: string, model: string,
  connectionId: string) {
  const identity = async () => {
    const { ownerId, sessionId: login } = await currentModelOwner(storage);
    return JSON.stringify([ownerId, login]);
  };
  const original = await identity();
  const root = await fs.realpath(resolveSessionPath(storage, { employeeId, sessionId }));
  return async (args: Record<string, unknown>, callId: string, signal: AbortSignal): Promise<CallToolResult> => {
    const { prompt, reference_path: reference, change_area: requestedArea } = args;
    if (Object.keys(args).some(key => !Object.hasOwn(managedImageTool.inputSchema.properties, key)) ||
        typeof prompt !== 'string' || !prompt.trim() || prompt.length > 12000 ||
        reference !== undefined && (typeof reference !== 'string' || !reference || reference.length > 4096))
      throw Error('Provide an image prompt and, for an edit, one session reference_path.');
    const area = changeArea(requestedArea);
    if (area && reference === undefined) throw Error('change_area applies only to an edit with reference_path.');
    const assertOwner = async () => {
      signal.throwIfAborted();
      if (await identity() !== original ||
          await fs.realpath(resolveSessionPath(storage, { employeeId, sessionId })) !== root)
        throw Error('Original image session required.');
    };
    await assertOwner();
    if (!await admitCodexConnectorCall({ employeeId, sessionId, signal, readOnly: false, destructive: false,
      hook: { tool_name: CODEX_IMAGE_TOOL, tool_use_id: callId, tool_input: args } }))
      throw Error('Image request was not approved.');
    // Use the chat's own pool: the Aglit Account Pool or the team's pool.
    const pool = connectionId === AGLIT_ACCOUNT_POOL_CONNECTION_ID
      ? (await aglitAccountPoolConnections({ userDataPath: storage.userDataPath, assertOwner,
        connectionIds: [AGLIT_ACCOUNT_POOL_CONNECTION_ID] }))[0]
      : await (await userModelConnections(storage)).hostedPool(connectionId, model).catch((error: unknown) => {
        console.warn('[PoolImage] team pool unavailable', connectionId, model, error instanceof Error ? error.message : String(error));
        return undefined;
      });
    await assertOwner();
    if (!pool?.available || !pool.models.some(m => m.id === model && m.provider === 'codex'))
      throw Error('The selected Codex model is unavailable in this chat’s model account pool (' + connectionId + ').');
    const referenceImage = typeof reference === 'string' ? await readReference(root, reference) : undefined;
    const content = [{ type: 'input_text', text: prompt },
      ...(referenceImage ? [{ type: 'input_image', image_url: referenceImage.url }] : [])];
    // The signed managed route owns account rotation, team membership and quota.
    // Never reissue an image operation on a personal account after an ambiguous result.
    // The wire schema admits structured Responses input. The generated
    // client currently narrows that unconstrained field to a string.
    const request = { model, store: false, stream: false,
      instructions: 'Use the image generation tool once. When a reference is provided edit it as requested.',
      input: [{ role: 'user', content }], tools: [{ type: 'image_generation' }], tool_choice: 'required' };
    const { validateNativeModelResponse } = await import('../../routers/model-connections-router');
    validateNativeModelResponse(request);
    const dispatch = await pool.dispatch(request as unknown as Parameters<typeof pool.dispatch>[0], signal);
    let png: Buffer;
    try { png = await imageResult(dispatch.response); }
    finally { await dispatch.release(); }
    if (referenceImage && area) png = await keepOutside(referenceImage.png, png, area);
    const preview = await sharp(png).resize({ width: 768, height: 768, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    await assertOwner();
    const folder = path.join(root, 'proofs');
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    if (await fs.realpath(folder) !== folder) throw Error('Original proof folder required.');
    const name = 'pool-image-' + randomUUID() + '.png';
    const target = path.join(folder, name);
    signal.throwIfAborted();
    await fs.writeFile(target, png, { flag: 'wx', mode: 0o600 });
    return { content: [{ type: 'text', text: 'Saved full PNG at ' + target + '\nChat asset: /session-assets/' +
      employeeId + '/' + sessionId + '/proofs/' + name }, { type: 'image', mimeType: 'image/png', data: preview.toString('base64') }] };
  };
}
