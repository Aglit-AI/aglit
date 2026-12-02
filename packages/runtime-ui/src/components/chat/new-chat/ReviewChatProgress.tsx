import { useEffect, useState } from 'react';
import { buildEmployeeChatPath, type SessionConversation } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../../api/runtime-api';
import { isSessionProofImagePath } from '../../../utils/sessionAssetPath';
import { MarkdownRenderer } from '../../MarkdownRenderer';
import { appendSessionAssetDeviceScope } from '../../shared/secureMediaRouting';
import { useProjectReadScope } from './project-read-cache';

/** Where the started chat appears: the chat page, inline on the review, or fullscreen beside Projects. */
export type ProjectChatView = 'chat' | 'review' | 'beside-projects';
export type ProjectChatRequest = { sessionId: string; requestId: string; employeeId: string; deviceId: string };
export type ReviewChatStarted = (request: ProjectChatRequest) => void;
export type StartReviewChat = (path: string, message: string, onStarted?: ReviewChatStarted, view?: ProjectChatView) => Promise<void>;

type Props = {
  employeeId: string;
  deviceId?: string;
  sessionId: string;
  requestId: string;
  kind: 'demonstration' | 'resolution';
  onResult?(): void;
  onRetry?(): void;
};

export function ReviewChatProgress({ employeeId, deviceId, sessionId, requestId, kind, onResult, onRetry }: Props) {
  const authScope = useProjectReadScope();
  const readScope = JSON.stringify([authScope, employeeId, deviceId, sessionId, requestId, kind]);
  const [snapshot, setSnapshot] = useState<{ readScope: string; status: string; result?: string; blocked?: boolean; images?: string[] }>();
  const current = snapshot?.readScope === readScope ? snapshot : undefined;
  const finished = !!current?.result;
  useEffect(() => {
    if (finished) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      try {
        if (document.visibilityState === 'hidden') return;
        const response = await getRuntimeAPI().getChat(sessionId, employeeId,
          { includeMessages: true, includeToolExecutions: false, messageLimit: 20 }, deviceId ?? null,
          { fresh: true, revalidateAuthorization: true, timeoutMs: 5000 });
        const chat = (response.conversation ?? response.chat) as SessionConversation | undefined;
        if (!live || response.success === false || chat?.id !== sessionId || chat.employeeId !== employeeId ||
          (deviceId && chat.sessionContext?.deviceId !== deviceId)) return;
        const pattern = kind === 'demonstration' ? /^Demonstration (complete|blocked):[ \t]*([\s\S]*)$/i
          : /^Resolution (resolved|still conflicting):[ \t]*([\s\S]*)$/i;
        const request = chat.messages.findIndex(message => message.role === 'user' && !message.hidden && message.status !== 'queued' &&
          message.content?.trimEnd().endsWith(`\n\nProject action request: ${requestId}`));
        if (request < 0) return;
        const nextRequest = chat.messages.findIndex((message, index) => index > request && message.role === 'user' && !message.hidden && message.status !== 'queued');
        const waiting = nextRequest < 0 && !!chat.pausedAction &&
          new Date(chat.pausedAction.createdAt).getTime() >= new Date(chat.messages[request].timestamp).getTime();
        const finals = chat.messages.slice(request + 1, nextRequest < 0 ? undefined : nextRequest)
          .filter(message => message.role === 'assistant' && !message.hidden &&
          (message.messageType === 'message' || message.finalized === true));
        const final = finals.at(-1)?.content?.trim();
        const report = kind === 'demonstration' ? pattern.exec(final ?? '')
          : finals.map(message => pattern.exec(message.content?.trim() ?? '')).filter(match => match !== null).at(-1);
        const result = report?.[2].trim();
        const assetPrefix = `/session-assets/${encodeURIComponent(employeeId)}/${encodeURIComponent(sessionId)}/`;
        const assets = [...(result ?? '').matchAll(/(!?)\[[^\]]*\]\(<?(\/session-assets\/[^\s)>]+)>?\)/g)]
          .filter(([, , url]) => url.startsWith(assetPrefix));
        const images = [...new Set(assets.filter(([, image, url]) => image && isSessionProofImagePath(url)).map(([, , url]) => url))];
        const hasVisualProof = images.length > 0 || assets.some(([, image, url]) => !image && /\.(?:mp4|webm|mov)(?:[?#]|$)/i.test(url));
        const blocked = kind === 'demonstration' && !!final && !waiting &&
          (report?.[1].toLowerCase() !== 'complete' || !hasVisualProof);
        const status = waiting ? 'Waiting for input' : blocked ? 'Demonstration blocked'
          : report ? (kind === 'demonstration' ? 'Demonstration complete' : `Agent reports: ${report[1].toLowerCase()}`)
          : 'Chat started · awaiting result';
        const blockedResult = report?.[1].toLowerCase() === 'complete' ?
          `No visual proof from this demonstration chat was provided.\n\n${result ?? ''}` : result || final;
        setSnapshot({ readScope, status, blocked, images: kind === 'demonstration' && !blocked && !waiting ? images : undefined, result: waiting ? undefined
          : blocked ? blockedResult : report ? result || status : undefined });
      } catch {
        if (live) setSnapshot({ readScope, status: 'Chat started · reconnecting' });
      } finally {
        if (live) timer = setTimeout(() => void check(), 5000);
      }
    };
    void check();
    return () => { live = false; clearTimeout(timer); };
  }, [deviceId, employeeId, finished, kind, readScope, requestId, sessionId]);
  useEffect(() => { if (finished) onResult?.(); }, [finished, onResult]);

  return <div className="min-w-0 space-y-1 text-xs">
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span role="status" className={current?.blocked ? 'font-semibold text-[var(--aglit-color-danger)]' : undefined}>
        {current?.status ?? 'Chat started · awaiting result'}</span>
      <a href={buildEmployeeChatPath(employeeId, { deviceId, sessionId })} target="_blank" rel="noreferrer" className="underline">Open chat</a>
      {current?.blocked && onRetry && <button type="button" onClick={onRetry} className="min-h-10 px-2 font-medium underline">Retry</button>}
    </div>
    {current?.result && <MarkdownRenderer content={current.result} className="min-w-0 break-words"
      sessionResourceScope={{ employeeId, deviceId, sessionId }} />}
    {current?.images?.map((url, index) => <a key={url} href={appendSessionAssetDeviceScope(url, { deviceId, employeeId })}
      target="_blank" rel="noreferrer" className="mr-3 inline-block py-2 underline">Open proof image {index + 1}</a>)}
  </div>;
}
