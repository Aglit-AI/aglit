/**
 * File tool request components
 */
import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { FileText, ShieldAlert } from 'lucide-react';

import {
  SplitDiffPreview,
  extractPatchFilePath,
  sanitizeDiffDisplayText,
} from '../../../live-stream/SplitDiffPreview';
import { FilePreviewSurface } from '../../../shared/FilePreviewSurface';
import { ScreenshotPreview } from '../../../tool-previews/screenshot-preview';
import { KeyValueGrid } from '../../browserPreviewUtils';
import { RequestHeader } from '../../components/BaseToolPreview';
import { redactSessionPathForDisplay, redactSessionPathsInText } from '../../filePathPrivacy';
import { ToolRequestProps } from '../../shared';

function formatPath(path: string | undefined): string {
  const redactedPath = sanitizeDiffDisplayText(redactSessionPathForDisplay(path) ?? '').trim();
  if (!redactedPath) return '';
  if (redactedPath.length <= 64) {
    return redactedPath;
  }
  const segments = redactedPath.split(/[\\/]/u).filter(Boolean);
  if (segments.length >= 3) {
    return `…/${segments.slice(-3).join('/')}`;
  }
  return `…${redactedPath.slice(-61)}`;
}

function isLikelyLocalAbsolutePath(path: string | undefined): boolean {
  if (!path) return false;
  const trimmed = path.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/')) return true;
  return /^[A-Za-z]:[\\/]/.test(trimmed);
}

function isRawHostPathUrl(url: string): boolean {
  try {
    const parsed = new URL(url, 'http://aglit.local');
    const pathname = parsed.pathname || '';
    return /^\/(?:Users|home|var|tmp|private|Volumes|mnt|opt|Library)\//.test(pathname);
  } catch {
    return false;
  }
}

function resolveFilePreviewUrlWithContext(
  candidates: Array<string | undefined>,
  hostFileContext?: { agentId?: string | null; sessionId?: string | null }
): string | null {
  for (const candidate of candidates) {
    if (!candidate) continue;
    const resolved = resolveSessionAssetSrc([candidate], { hostFileContext });
    if (!resolved) continue;
    // Reject fallback URLs like http://localhost:xxxx/Users/... that are not session-assets.
    if (
      isLikelyLocalAbsolutePath(candidate) &&
      !resolved.includes('/session-assets/') &&
      !resolved.startsWith('file://')
    ) {
      continue;
    }
    if (isRawHostPathUrl(resolved) && !resolved.includes('/session-assets/')) {
      continue;
    }
    return resolved;
  }
  return null;
}

function resolvePreviewImageUrl(candidates: Array<string | undefined>): string | null {
  return resolveFilePreviewUrlWithContext(candidates);
}

// p1_file_view
export const FileViewRequest = memo(
  ({ args, result, _meta, agentId, sessionId }: ToolRequestProps) => {
    const filePath =
      typeof args.path === 'string'
        ? args.path
        : typeof args.file_path === 'string'
          ? args.file_path
          : undefined;
    const displayFilePath = redactSessionPathForDisplay(filePath);
    const lineRangeStart =
      typeof args.line_range_start === 'number' ? args.line_range_start : undefined;
    const lineRangeEnd = typeof args.line_range_end === 'number' ? args.line_range_end : undefined;
    const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
    const resultMeta =
      result && typeof result === 'object' && '_meta' in result && result._meta
        ? (result._meta as Record<string, unknown>)
        : undefined;
    const assetMetadata =
      _meta?.assetEvent &&
      typeof _meta.assetEvent === 'object' &&
      'metadata' in _meta.assetEvent &&
      _meta.assetEvent.metadata &&
      typeof _meta.assetEvent.metadata === 'object'
        ? (_meta.assetEvent.metadata as Record<string, unknown>)
        : undefined;
    const previewCandidates = [
      typeof args.imagePath === 'string' ? args.imagePath : undefined,
      typeof args.filePath === 'string' ? args.filePath : undefined,
      typeof args.sessionAssetUri === 'string' ? args.sessionAssetUri : undefined,
      typeof args.sessionReadPath === 'string' ? args.sessionReadPath : undefined,
      typeof args.latestFramePath === 'string' ? args.latestFramePath : undefined,
      typeof assetMetadata?.imagePath === 'string' ? assetMetadata.imagePath : undefined,
      typeof assetMetadata?.sessionAssetUri === 'string'
        ? assetMetadata.sessionAssetUri
        : undefined,
      typeof _meta?.imagePath === 'string' ? _meta.imagePath : undefined,
      typeof _meta?.sessionAssetUri === 'string' ? _meta.sessionAssetUri : undefined,
      typeof _meta?.sessionReadPath === 'string' ? _meta.sessionReadPath : undefined,
      typeof resultMeta?.imagePath === 'string' ? resultMeta.imagePath : undefined,
      typeof resultMeta?.sessionAssetUri === 'string' ? resultMeta.sessionAssetUri : undefined,
      typeof resultMeta?.sessionReadPath === 'string' ? resultMeta.sessionReadPath : undefined,
      filePath,
    ];
    const previewMimeType =
      (typeof args.mimeType === 'string' ? args.mimeType : undefined) ??
      (typeof _meta?.mimeType === 'string' ? _meta.mimeType : undefined) ??
      (typeof resultMeta?.mimeType === 'string' ? resultMeta.mimeType : undefined);
    const hostContextAgentId =
      (typeof agentId === 'string' && agentId.trim().length > 0
        ? agentId.trim()
        : typeof _meta?.agentId === 'string' && _meta.agentId.trim().length > 0
          ? _meta.agentId.trim()
          : typeof args.agentId === 'string' && args.agentId.trim().length > 0
            ? args.agentId.trim()
            : null) ?? null;
    const hostContextSessionId =
      (typeof sessionId === 'string' && sessionId.trim().length > 0
        ? sessionId.trim()
        : typeof _meta?.sessionId === 'string' && _meta.sessionId.trim().length > 0
          ? _meta.sessionId.trim()
          : typeof args.sessionId === 'string' && args.sessionId.trim().length > 0
            ? args.sessionId.trim()
            : null) ?? null;
    const hostFileContext =
      hostContextAgentId && hostContextSessionId
        ? {
            agentId: hostContextAgentId,
            sessionId: hostContextSessionId,
          }
        : undefined;
    const previewUrl = resolveFilePreviewUrlWithContext(previewCandidates, hostFileContext);
    const metadataRows = [
      { label: 'Start', value: lineRangeStart },
      { label: 'End', value: lineRangeEnd },
      { label: 'Window', value: windowId, mono: true },
    ].filter(row => row.value !== undefined && row.value !== null);
    return (
      <div className="space-y-2">
        <FilePreviewSurface filePath={filePath} sourceUrl={previewUrl} mimeType={previewMimeType} />
        {displayFilePath && (
          <div
            className="overflow-hidden text-ellipsis whitespace-nowrap text-[10px] text-slate-300 font-mono"
            title={displayFilePath}
          >
            {formatPath(displayFilePath)}
          </div>
        )}
        {metadataRows.length > 0 ? <KeyValueGrid rows={metadataRows} /> : null}
      </div>
    );
  }
);
FileViewRequest.displayName = 'FileViewRequest';

// p1_file action="write"
export const FileWriteRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const displayFilePath = redactSessionPathForDisplay(filePath);
  const content = typeof args.content === 'string' ? args.content : undefined;
  const overwrite = typeof args.overwrite === 'boolean' ? args.overwrite : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5 rounded border border-slate-700/60 bg-slate-900/60 p-2">
      <RequestHeader
        title={`${t('toolRequest.writeFile')}${filePath ? ` ${formatPath(filePath)}` : ''}`}
        reason={reason}
      />
      {displayFilePath && (
        <div className="rounded border border-slate-700/60 bg-slate-950/70 px-2 py-1.5 text-[10px] text-slate-300 font-mono break-all">
          {displayFilePath}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.overwrite'), value: overwrite },
          { label: t('toolRequest.labels.chars'), value: content ? content.length : undefined },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
        ]}
      />
      {content && (
        <pre className="px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-slate-300 font-mono overflow-x-auto max-h-[100px]">
          {content.length > 400 ? content.slice(0, 400) + '\n...' : content}
        </pre>
      )}
    </div>
  );
});
FileWriteRequest.displayName = 'FileWriteRequest';

// p1_file action="update"
export const FileUpdateRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const content = typeof args.content === 'string' ? args.content : undefined;
  const patchText = typeof args.patch === 'string' ? args.patch : undefined;
  const effectiveFilePath = filePath ?? extractPatchFilePath(patchText);
  const displayFilePath = formatPath(effectiveFilePath);
  const mode =
    typeof args.mode === 'string'
      ? args.mode
      : typeof args.action === 'string' && args.action === 'patch'
        ? 'patch'
        : undefined;
  const startLine = typeof args.start_line === 'number' ? args.start_line : undefined;
  const endLine = typeof args.end_line === 'number' ? args.end_line : undefined;
  const lineNumbers = Array.isArray(args.line_numbers) ? args.line_numbers : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  const lineNumbersDisplay =
    lineNumbers && lineNumbers.length > 0
      ? lineNumbers
          .slice(0, 8)
          .map(item => String(item))
          .join(', ')
      : undefined;
  return (
    <div className="space-y-1.5 rounded border border-border/60 bg-card/60 p-2">
      {mode === 'patch' && (
        <div className="flex items-center gap-1 text-[10px] text-foreground/80">
          <FileText size={12} />
          <span className="font-medium">Patch</span>
        </div>
      )}
      <RequestHeader
        title={`${t('toolRequest.updateFile')}${mode ? ` (${mode})` : ''}`}
        reason={reason}
      />
      {displayFilePath && (
        <div
          className="max-w-full truncate rounded-md border border-border/60 bg-muted/40 px-2 py-1 text-[10px] font-mono text-foreground/75"
          title={sanitizeDiffDisplayText(effectiveFilePath ?? '')}
        >
          {displayFilePath}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.mode'), value: mode },
          { label: t('toolRequest.labels.start'), value: startLine },
          { label: t('toolRequest.labels.end'), value: endLine },
          { label: t('toolRequest.labels.lines'), value: lineNumbersDisplay },
          {
            label: t('toolRequest.labels.chars'),
            value: content ? content.length : patchText ? patchText.length : undefined,
          },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
        ]}
      />
      {patchText ? (
        <SplitDiffPreview
          diffText={patchText.length > 2000 ? patchText.slice(0, 2000) + '\n...' : patchText}
          className="rounded border border-black/10"
        />
      ) : content ? (
        <pre className="px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-slate-300 font-mono overflow-x-auto max-h-[100px]">
          {content.length > 400 ? content.slice(0, 400) + '\n...' : content}
        </pre>
      ) : null}
    </div>
  );
});
FileUpdateRequest.displayName = 'FileUpdateRequest';

// p1_file_delete
export const FileDeleteRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const displayFilePath = redactSessionPathForDisplay(filePath);
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5 rounded border border-slate-700/60 bg-slate-900/60 p-2">
      <RequestHeader
        title={`${t('toolRequest.deleteFile')}${filePath ? ` ${formatPath(filePath)}` : ''}`}
        reason={reason}
      />
      {displayFilePath && (
        <div className="rounded border border-slate-700/60 bg-slate-950/70 px-2 py-1.5 text-[10px] text-slate-300 font-mono break-all">
          {displayFilePath}
        </div>
      )}
      <KeyValueGrid
        rows={[{ label: t('toolRequest.labels.window'), value: windowId, mono: true }]}
      />
    </div>
  );
});
FileDeleteRequest.displayName = 'FileDeleteRequest';

// p1_file_image_analyze
export const FileImageAnalyzeRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const query = typeof args.query === 'string' ? args.query : undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  const imageUrl = resolvePreviewImageUrl([filePath]);
  return (
    <ScreenshotPreview
      screenshotUrl={imageUrl ?? undefined}
      icon={<FileText size={12} />}
      title={t('toolRequest.analyzeImage')}
      reason={reason}
      description={
        query ? <div className="line-clamp-2 text-[9px] text-black/65">{query}</div> : undefined
      }
    />
  );
});
FileImageAnalyzeRequest.displayName = 'FileImageAnalyzeRequest';

// p1_file action=image_to_text
export const FileImageToTextRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  const imageUrl = resolvePreviewImageUrl([filePath]);
  return (
    <ScreenshotPreview
      screenshotUrl={imageUrl ?? undefined}
      icon={<FileText size={12} />}
      title={t('toolRequest.imageToText')}
      reason={reason}
    />
  );
});
FileImageToTextRequest.displayName = 'FileImageToTextRequest';

// p1_file_search
export const FileSearchRequest = memo(({ args }: ToolRequestProps) => {
  const action = typeof args.action === 'string' ? args.action.toLowerCase() : undefined;
  const queryCandidates = [args.pattern, args.query, args.file_pattern, args.glob];
  const query = queryCandidates.find(
    candidate => typeof candidate === 'string' && candidate.trim().length > 0
  ) as string | undefined;
  const displayQuery = redactSessionPathsInText(query);
  const displayPath = redactSessionPathForDisplay(
    typeof args.path === 'string' ? args.path : undefined
  );
  const label =
    action === 'search_content'
      ? 'Searching file contents'
      : action === 'search_paths'
        ? 'Finding files'
        : 'Searching files';
  return (
    <div className="flex h-[120px] min-w-0 flex-col justify-center gap-1 text-neutral-900">
      <div className="text-xs font-medium">{label}</div>
      {displayQuery ? (
        <div className="truncate font-mono text-[11px] text-neutral-700">“{displayQuery}”</div>
      ) : null}
      {displayPath ? (
        <div className="truncate text-[10px] text-neutral-500">in {displayPath}</div>
      ) : null}
    </div>
  );
});
FileSearchRequest.displayName = 'FileSearchRequest';

// p1_file_open
export const FileOpenRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const displayFilePath = redactSessionPathForDisplay(filePath);
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5 rounded border border-amber-500/40 bg-amber-500/5 p-2">
      <RequestHeader
        title={`${t('toolRequest.openFile')}${filePath ? ` ${formatPath(filePath)}` : ''}`}
        reason={reason}
      />
      {displayFilePath && (
        <div className="rounded border border-slate-700/60 bg-slate-950/70 px-2 py-1.5 text-[10px] text-slate-300 font-mono break-all">
          {displayFilePath}
        </div>
      )}
      {/* Security Warning */}
      <div className="rounded border border-rose-500/50 bg-rose-500/10 px-2 py-1.5">
        <div className="flex items-start gap-1.5">
          <ShieldAlert size={12} className="mt-0.5 flex-shrink-0 text-rose-400" />
          <div>
            <div className="text-[10px] font-semibold text-rose-300">
              {t('toolRequest.securityWarning')}
            </div>
            <p className="mt-0.5 text-[10px] text-rose-200/80">
              {t('toolRequest.openFileWarning')}
            </p>
          </div>
        </div>
      </div>
      <KeyValueGrid
        rows={[{ label: t('toolRequest.labels.window'), value: windowId, mono: true }]}
      />
    </div>
  );
});
FileOpenRequest.displayName = 'FileOpenRequest';
