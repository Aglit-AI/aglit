import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { SessionTodoProof } from '@aglit-ai/types';
import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { PathManager } from '../../utils/path-manager';

export const manualTodoActor = Symbol('manualTodoActor');

export async function createManualTodoProof(
  employeeId: string,
  sessionId: string,
  actorEmail: string
): Promise<SessionTodoProof> {
  const caption = `${actorEmail} marked task as complete`;
  const id = `user-completed-${randomUUID()}`;
  const filename = `${id}.png`;
  const segments = ['assets', 'todos', filename];
  const destination = employeeStoragePath(
    PathManager.getUserDataPath(), employeeId, 'sessions', sessionId, ...segments
  );
  const assetUri = `/session-assets/${[employeeId, sessionId, ...segments].map(encodeURIComponent).join('/')}`;
  const width = 320;
  const emailLines = actorEmail.match(/.{1,14}/gu) ?? [];
  const height = Math.max(216, 126 + emailLines.length * 40);
  const textLines = emailLines.map((line, index) => {
    const escaped = line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<text x="16" y="${50 + index * 40}" fill="#16332a" font-family="monospace" font-size="32">${escaped}</text>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
  <rect width="${width}" height="${height}" fill="#edf8f2"/>
    ${textLines}
  <text x="16" y="${height - 60}" fill="#29624f" font-family="sans-serif" font-size="30">marked task as</text>
  <text x="16" y="${height - 24}" fill="#29624f" font-family="sans-serif" font-size="30">complete</text>
  </svg>`;
  const { default: sharp } = await import('sharp');
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, png, { flag: 'wx' });
  return {
    id, toolName: 'user_action', displayName: 'Manual completion', timestamp: Date.now(),
    description: caption, assetUri, framePath: assetUri, mimeType: 'image/png', success: true,
  };
}
