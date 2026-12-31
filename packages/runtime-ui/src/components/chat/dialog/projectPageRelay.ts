import { useEffect, type RefObject } from 'react';
import type { ProjectSurface } from '@aglit-ai/types';
import { runtimeAPI } from '../../../api/runtime-api';

type LocalPage = NonNullable<ProjectSurface['local']>;
/** Leave room on the shared device connection for chats and the desktop. */
const MAX_PARALLEL = 8;
const MAX_WAITING = 32;
const MAX_FILE_BYTES = 16 * 1024 * 1024;

/** Each local page runs on its own origin, away from the Console. Only the Production Console has those origins. */
export function localPageOrigin(local: LocalPage | undefined): string | null {
  if (!local || !/^[a-f0-9]{32}$/.test(local.id)) return null;
  return window.location.hostname === 'console.aglit.ai' ? `https://${local.id}-page.aglit.ai` : null;
}

export const isLocalPage = (url: string): boolean =>
  URL.canParse(url) && new URL(url).protocol === 'http:' && ['localhost', '127.0.0.1'].includes(new URL(url).hostname);

/** The address to frame for a localhost page: the loader on its own origin. */
export function localPageFrameUrl(local: LocalPage | undefined, page: string): string | null {
  const origin = localPageOrigin(local);
  if (!origin) return null;
  const { pathname, search } = new URL(page);
  return `${origin}/_aglit/page#${encodeURIComponent(pathname + search)}`;
}

const bytes = (base64: string): ArrayBuffer => {
  if (typeof base64 !== 'string' || base64.length > Math.ceil(MAX_FILE_BYTES / 3) * 4) {
    throw new Error('Project file exceeds the preview limit.');
  }
  const text = atob(base64);
  const out = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) out[index] = text.charCodeAt(index);
  return out.buffer;
};

/** Answers the framed page's file requests from the computer, over this viewer's encrypted connection. */
export function useProjectPageRelay(frame: RefObject<HTMLIFrameElement | null>, local: LocalPage | undefined, pageKey: string): void {
  const id = local?.id, deviceId = local?.deviceId, employeeId = local?.employeeId;
  useEffect(() => {
    const origin = id && deviceId && employeeId ? localPageOrigin({ id, deviceId, employeeId }) : null;
    if (!origin || !id || !deviceId || !employeeId) return;
    const waiting: Array<() => Promise<void>> = [];
    let active = 0;
    let closed = false;
    const next = () => {
      while (!closed && active < MAX_PARALLEL && waiting.length) {
        active += 1;
        void waiting.shift()!().finally(() => { active -= 1; next(); });
      }
    };
    const onMessage = (event: MessageEvent) => {
      const port = event.ports[0];
      if (event.origin !== origin || event.source !== frame.current?.contentWindow || event.data?.type !== 'aglit-page-request' || !port) return;
      if (waiting.length >= MAX_WAITING) {
        port.postMessage({ error: 'Too many pending project files. Retry shortly.' });
        return;
      }
      const { method, path, headers } = event.data.request ?? {};
      waiting.push(async () => {
        try {
          const answer = await runtimeAPI.instance.readProjectPage({ page_id: id, deviceId, employeeId }, { method, path, headers });
          if (closed) return;
          const body = bytes(answer.bodyBase64);
          port.postMessage({ status: answer.status, headers: answer.headers, body }, [body]);
        } catch (error) {
          if (closed) return;
          console.warn('[project-page] read failed', { page: id, error });
          port.postMessage({ error: error instanceof Error ? error.message : 'The computer did not answer.' });
        }
      });
      next();
    };
    window.addEventListener('message', onMessage);
    return () => { closed = true; window.removeEventListener('message', onMessage); };
  }, [frame, id, deviceId, employeeId, pageKey]);
}
