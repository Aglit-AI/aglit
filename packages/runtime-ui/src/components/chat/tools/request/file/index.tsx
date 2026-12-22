/**
 * File tool request components
 */
import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { useTypedTranslation } from '@/i18n';

import { type ReactNode, memo } from 'react';

import { FileText, Search, ShieldAlert } from 'lucide-react';

import { sanitizeDiffDisplayText } from '../../../live-stream/SplitDiffPreview';
import { FilePreviewSurface, inferPreviewKind, readsWholeFileForPreview } from '../../../shared/FilePreviewSurface';
import { ScreenshotPreview } from '../../../tool-previews/screenshot-preview';
import { KeyValueGrid } from '../../browserPreviewUtils';
import { ToolPreviewHeader } from '../../components/ToolPreviewHeader';
import { redactSessionPathForDisplay, redactSessionPathsInText } from '../../filePathPrivacy';
import { ToolRequestProps } from '../../shared';
import { describeSearchQuery, truncatePathPrefix } from '../../searchPreviewText';

const FILE_REQUEST_SURFACE_CLASS = 'flex min-w-0 flex-col gap-1 py-1 text-neutral-900';
const FILE_REQUEST_TITLE_CLASS = 'text-xs font-medium';
const FILE_REQUEST_PATH_CLASS = 'truncate font-mono text-[11px] text-neutral-700';

function FileActionRequest({
  title,
  path,
  children,
}: {
  title: string;
  path?: string;
  children?: ReactNode;
}) {
  const displayPath = redactSessionPathForDisplay(path);
  return (
    <div className={FILE_REQUEST_SURFACE_CLASS}>
      <div className={FILE_REQUEST_TITLE_CLASS}>{title}</div>
      {displayPath ? (
        <div
          className={`${FILE_REQUEST_PATH_CLASS} text-left`}
          style={{ direction: 'rtl' }}
          title={displayPath}
        >
          <bdi dir="ltr">{formatPath(displayPath)}</bdi>
        </div>
      ) : null}
      {children}
    </div>
  );
}

function formatPath(path: string | undefined): string {
  const redactedPath = sanitizeDiffDisplayText(redactSessionPathForDisplay(path) ?? '').trim();
  return truncatePathPrefix(redactedPath);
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
  hostFileContext?: { employeeId?: string | null; sessionId?: string | null }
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
  ({
    args, result, _meta, employeeId, sessionId, awaitingApproval = false,
  }: ToolRequestProps & { awaitingApproval?: boolean }) => {
    const filePath =
      typeof args.path === 'string'
        ? args.path
        : typeof args.file_path === 'string'
          ? args.file_path
          : undefined;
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
    const hostContextEmployeeId =
      (typeof employeeId === 'string' && employeeId.trim().length > 0
        ? employeeId.trim()
        : typeof _meta?.employeeId === 'string' && _meta.employeeId.trim().length > 0
          ? _meta.employeeId.trim()
          : typeof args.employeeId === 'string' && args.employeeId.trim().length > 0
            ? args.employeeId.trim()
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
      hostContextEmployeeId && hostContextSessionId
        ? {
            employeeId: hostContextEmployeeId,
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
      <FileActionRequest title="Viewing file" path={filePath}>
        {metadataRows.length > 0 ? <KeyValueGrid rows={metadataRows} /> : null}
        {/* These previews download the whole file, and the response shows its content anyway.
            An approval has no response, and the person needs to see what they allow. */}
        {!awaitingApproval && readsWholeFileForPreview(inferPreviewKind(filePath, previewMimeType)) ? null : (
          <FilePreviewSurface filePath={filePath} sourceUrl={previewUrl} mimeType={previewMimeType} />
        )}
      </FileActionRequest>
    );
  }
);
FileViewRequest.displayName = 'FileViewRequest';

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
  const searchDescription = displayQuery
    ? describeSearchQuery(displayQuery, action === 'search_content' || typeof args.pattern === 'string')
    : null;
  const label =
    action === 'search_content'
      ? 'Searching file contents'
      : action === 'search_paths'
        ? 'Finding files'
        : 'Searching files';
  return (
    <div className="min-w-0 space-y-1 py-1 text-neutral-900" data-file-search-request>
      <ToolPreviewHeader icon={<Search size={12} />} title={label} hideReason />
      <div className="min-w-0 space-y-1 rounded-md border border-border/60 bg-muted/20 px-2 py-1.5 text-[10px] leading-[14px]">
        {displayQuery ? (
          <div className="break-words text-neutral-700" title={displayQuery}>
            Searching for {searchDescription}
          </div>
        ) : null}
        <div className="break-words text-neutral-500" title={displayPath}>
          in {displayPath ? `“${formatPath(displayPath)}”` : 'the current folder'}
        </div>
        {action === 'search_content' && typeof args.glob === 'string' ? (
          <div className="break-words text-neutral-500">
            Files: {redactSessionPathsInText(args.glob)}
          </div>
        ) : null}
      </div>
    </div>
  );
});
FileSearchRequest.displayName = 'FileSearchRequest';

// p1_file_open
export const FileOpenRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  return (
    <FileActionRequest title={t('toolRequest.openFile')} path={filePath}>
      <div className="rounded-md border border-rose-200 bg-rose-50 px-2 py-1.5">
        <div className="flex items-start gap-1.5">
          <ShieldAlert size={12} className="mt-0.5 flex-shrink-0 text-rose-600" />
          <div>
            <div className="text-[10px] font-semibold text-rose-800">
              {t('toolRequest.securityWarning')}
            </div>
            <p className="mt-0.5 text-[10px] text-rose-700">{t('toolRequest.openFileWarning')}</p>
          </div>
        </div>
      </div>
      <KeyValueGrid
        rows={[{ label: t('toolRequest.labels.window'), value: windowId, mono: true }]}
      />
    </FileActionRequest>
  );
});
FileOpenRequest.displayName = 'FileOpenRequest';
