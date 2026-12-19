import { type ReactNode, useRef, useState } from 'react';

import { readSessionRequestBinding } from '../api/sessionRequestScope';
import { executeTool } from '../hooks/useToolsAPI';
import { extractSessionIdFromSessionAssetPath } from '../utils/sessionAssetPath';
import { getSessionMediaLinkKind } from './markdownMediaIdentity';
import { absoluteSessionPathToSessionAssets, SecureAudio, SecureVideo } from './shared/SecureMedia';
import { appendSessionAssetDeviceScope } from './shared/secureMediaRouting';
import { Dialog } from './Dialog';
import type { SessionResourceScope } from './chat/live-stream/SessionResourceLink';
import { FileTextContent } from './chat/shared/FileTextPreview';

/** Filesystem paths are not application routes, even when they begin with '/'. */
export function parseLocalFileLink(href: string | undefined): { path: string; line: number } | null {
  if (!href || href.startsWith('//') || /^(?:https?:|mailto:)/i.test(href)) return null;
  let path: string;
  try { path = decodeURIComponent(href); } catch { return null; }
  if (/^\/(?:session-assets|session-resources|employees|devices|remote-access)(?:\/|$)/.test(path)) return null;
  const location = path.match(/(?::(\d+)|#L?(\d+))$/);
  const line = location ? Number(location[1] ?? location[2]) : 1;
  if (location) path = path.slice(0, -location[0].length);
  if (!Number.isSafeInteger(line) || line < 1) return null;
  if (!/^(?:\/(?!\/)|[A-Za-z]:[\\/])/.test(path) || !/\.[A-Za-z0-9_-]+$/.test(path)) return null;
  return { path, line };
}

export function LocalFileLink({ href, scope, children, className }: {
  href: string;
  scope?: SessionResourceScope;
  children?: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<
    { kind: 'text'; content: string } | { kind: 'video' | 'audio'; src: string } | null
  >(null);
  const [error, setError] = useState('');
  const busy = useRef(false);
  const file = parseLocalFileLink(href);
  const activate = async () => {
    setOpen(true);
    if (busy.current || preview) return;
    if (!file || !scope?.employeeId || !scope.sessionId) {
      setError('This file cannot be opened without its original chat and device.');
      return;
    }
    busy.current = true;
    setError('');
    try {
      // Recover only the original chat's saved binding. A selected desktop can belong
      // to a different conversation, and duplicate session IDs require explicit scope.
      let deviceId = scope.deviceId?.trim();
      if (!deviceId) {
        const binding = readSessionRequestBinding(scope.sessionId);
        if (binding?.employeeId === scope.employeeId) deviceId = binding.deviceId?.trim();
      }
      if (!deviceId) throw new Error('Reopen this chat on its original device to view the file.');
      const result = await executeTool({
        toolName: 'p1_file',
        args: { action: 'view', file_path: file.path, start_line: file.line, max_lines: 200, open_in_ide: false },
        employeeId: scope.employeeId,
        sessionId: scope.sessionId,
        deviceId,
        userInitiated: true,
        source: 'user',
        x_aglit_ai_tool_reason: 'Read linked file from chat',
      });
      if (!result.success || result.isError) throw new Error(result.error || 'Unable to read this file.');
      const raw = result.raw as {
        content?: Array<{ type: string; text?: string }>;
        _meta?: { sessionId?: string; sessionReadPath?: string; isBinary?: boolean };
      } | undefined;
      // Only use the authenticated file tool's session copy, never a host path from Markdown.
      const meta = raw?._meta;
      if (meta?.isBinary && typeof meta.sessionReadPath === 'string') {
        const asset = absoluteSessionPathToSessionAssets(meta.sessionReadPath);
        const kind = getSessionMediaLinkKind(asset);
        if (asset && kind) {
          if (meta.sessionId !== scope.sessionId ||
              extractSessionIdFromSessionAssetPath(asset) !== scope.sessionId) {
            throw new Error('This recording belongs to a different chat.');
          }
          const src = appendSessionAssetDeviceScope(asset, { employeeId: scope.employeeId, deviceId });
          setPreview({ kind, src });
          return;
        }
      }
      const text = raw?.content?.filter(item => item.type === 'text').map(item => item.text ?? '').join('\n');
      if (typeof text !== 'string' || !raw?.content?.some(item => item.type === 'text')) {
        throw new Error('No text preview is available for this file.');
      }
      setPreview({ kind: 'text', content: text });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to read this file.');
    } finally { busy.current = false; }
  };
  return <>
    <a href={href} className={className} data-prevent-assistant-dialog onClick={event => {
      event.preventDefault();
      event.stopPropagation();
      void activate();
    }}>{children}</a>
    <Dialog isOpen={open} onClose={() => setOpen(false)} title={file?.path.split(/[\\/]/).at(-1) ?? 'File'} maxWidth="5xl" contentClassName="p-3">
      <p className="mb-2 break-all text-xs text-muted-foreground">{file?.path}{file && file.line > 1 ? ` · line ${file.line}` : ''}</p>
      {error ? <p role="alert">{error}</p> : !preview ? (
        <p role="status">Loading file…</p>
      ) : preview.kind === 'text' ? (
        <FileTextContent content={preview.content} filePath={file?.path} heightClassName="h-[65vh]" />
      ) : preview.kind === 'video' ? (
        <SecureVideo src={preview.src} controls playsInline preload="auto"
          className="max-h-[65vh] w-full bg-black object-contain"
          fallback={<p role="status">Loading video…</p>} />
      ) : (
        <SecureAudio src={preview.src} controls className="w-full" />
      )}
    </Dialog>
  </>;
}
