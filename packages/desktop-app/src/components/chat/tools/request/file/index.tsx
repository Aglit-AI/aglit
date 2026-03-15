/**
 * File tool request components
 */
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { ShieldAlert } from 'lucide-react';

import { resolveSessionAssetSrc } from '../../../../../utils/sessionAssetUtils';
import { FilePreviewSurface } from '../../../shared/FilePreviewSurface';
import { SecureImage } from '../../../../shared/SecureMedia';
import { KeyValueGrid } from '../../browserPreviewUtils';
import { RequestHeader } from '../../components/BaseToolPreview';
import { ToolRequestProps } from '../../shared';

function formatPath(path: string | undefined): string {
  if (!path) return '';
  if (path.length <= 72) {
    return path;
  }
  const keep = 34;
  return `${path.slice(0, keep)}...${path.slice(-keep)}`;
}

function isLikelyLocalAbsolutePath(path: string | undefined): boolean {
  if (!path) return false;
  const trimmed = path.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/')) return true;
  return /^[A-Za-z]:[\\/]/.test(trimmed);
}

function toLocalFilePreviewUrl(path: string | undefined): string | null {
  if (!path) return null;
  const trimmed = path.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/')) {
    return `file://${trimmed}`;
  }
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) {
    return `file:///${trimmed.replace(/\\/g, '/')}`;
  }
  return null;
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
    if (candidate.trim().startsWith('file://')) {
      return candidate.trim();
    }
    // When no session context is available, prefer direct local file preview for host paths.
    if (isLikelyLocalAbsolutePath(candidate) && !hostFileContext) {
      const localPreviewUrl = toLocalFilePreviewUrl(candidate);
      if (localPreviewUrl) return localPreviewUrl;
    }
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
  for (const candidate of candidates) {
    if (!isLikelyLocalAbsolutePath(candidate)) continue;
    const localPreviewUrl = toLocalFilePreviewUrl(candidate);
    if (localPreviewUrl) return localPreviewUrl;
  }
  return null;
}

function resolvePreviewImageUrl(candidates: Array<string | undefined>): string | null {
  return resolveFilePreviewUrlWithContext(candidates);
}

function resolveSearchPathsIcon(): string {
  if (typeof navigator !== 'undefined') {
    const runtimeNavigator = navigator as Navigator & {
      userAgentData?: {
        platform?: string;
      };
    };
    const browserPlatform = (
      runtimeNavigator.userAgentData?.platform || runtimeNavigator.platform || ''
    ).toLowerCase();
    if (browserPlatform.includes('win')) {
      return '/icons/file-explorer-windows.svg';
    }
  }
  if (typeof process !== 'undefined' && process.platform === 'win32') {
    return '/icons/file-explorer-windows.svg';
  }
  return '/icons/finder-app-macos.png';
}

// p1_file_view
export const FileViewRequest = memo(({ args, result, _meta, agentId, sessionId }: ToolRequestProps) => {
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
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
    typeof assetMetadata?.sessionAssetUri === 'string' ? assetMetadata.sessionAssetUri : undefined,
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
      {filePath && (
        <div
          className="overflow-hidden text-ellipsis whitespace-nowrap text-[10px] text-slate-300 font-mono"
          title={filePath}
        >
          {formatPath(filePath)}
        </div>
      )}
      {metadataRows.length > 0 ? <KeyValueGrid rows={metadataRows} /> : null}
    </div>
  );
});
FileViewRequest.displayName = 'FileViewRequest';

// p1_file_write
export const FileWriteRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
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
      {filePath && (
        <div className="rounded border border-slate-700/60 bg-slate-950/70 px-2 py-1.5 text-[10px] text-slate-300 font-mono break-all">
          {filePath}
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

// p1_file_update
export const FileUpdateRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const content = typeof args.content === 'string' ? args.content : undefined;
  const patchText = typeof args.patch === 'string' ? args.patch : undefined;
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
    <div className="space-y-1.5 rounded border border-slate-700/60 bg-slate-900/60 p-2">
      {mode === 'patch' && (
        <div className="flex items-center gap-1 text-[10px] text-sky-300">
          <img
            src="/icons/textedit-app-macos.png"
            alt=""
            className="h-3 w-3 rounded-[2px] object-contain"
          />
          <span className="font-medium">TextEdit</span>
        </div>
      )}
      <RequestHeader
        title={`${t('toolRequest.updateFile')}${mode ? ` (${mode})` : ''}${filePath ? ` ${formatPath(filePath)}` : ''}`}
        reason={reason}
      />
      {filePath && (
        <div className="rounded border border-slate-700/60 bg-slate-950/70 px-2 py-1.5 text-[10px] text-slate-300 font-mono break-all">
          {filePath}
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
      {(content || patchText) && (
        <pre className="px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-slate-300 font-mono overflow-x-auto max-h-[100px]">
          {(content || patchText)!.length > 400
            ? (content || patchText)!.slice(0, 400) + '\n...'
            : content || patchText}
        </pre>
      )}
    </div>
  );
});
FileUpdateRequest.displayName = 'FileUpdateRequest';

// p1_file_delete
export const FileDeleteRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5 rounded border border-slate-700/60 bg-slate-900/60 p-2">
      <RequestHeader
        title={`${t('toolRequest.deleteFile')}${filePath ? ` ${formatPath(filePath)}` : ''}`}
        reason={reason}
      />
      {filePath && (
        <div className="rounded border border-slate-700/60 bg-slate-950/70 px-2 py-1.5 text-[10px] text-slate-300 font-mono break-all">
          {filePath}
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
    <div className="space-y-1.5 rounded border border-slate-700/60 bg-slate-900/60 p-1.5">
      <RequestHeader title={t('toolRequest.analyzeImage')} reason={reason} />
      {imageUrl && (
        <div className="rounded overflow-hidden border border-slate-700/60">
          <SecureImage
            src={imageUrl}
            alt={t('toolRequest.analyzeImage')}
            className="w-full h-auto max-h-[120px] object-contain bg-slate-900"
          />
        </div>
      )}
      {query && <div className="text-[9px] text-slate-400 line-clamp-2">{query}</div>}
    </div>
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
    <div className="space-y-1.5 rounded border border-slate-700/60 bg-slate-900/60 p-1.5">
      <RequestHeader title={t('toolRequest.imageToText')} reason={reason} />
      {imageUrl && (
        <div className="rounded overflow-hidden border border-slate-700/60">
          <SecureImage
            src={imageUrl}
            alt={t('toolRequest.imageToText')}
            className="w-full h-auto max-h-[120px] object-contain bg-slate-900"
          />
        </div>
      )}
    </div>
  );
});
FileImageToTextRequest.displayName = 'FileImageToTextRequest';

// p1_file_annotate
export const FileAnnotateRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const assetPath = typeof args.assetPath === 'string' ? args.assetPath : undefined;
  const label = typeof args.label === 'string' ? args.label : undefined;
  const boundingBox =
    args.boundingBox && typeof args.boundingBox === 'object'
      ? (args.boundingBox as Record<string, unknown>)
      : undefined;
  const imageAnnotations = Array.isArray(args.imageAnnotations) ? args.imageAnnotations : undefined;
  const textSpans = Array.isArray(args.textSpans) ? args.textSpans : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5 rounded border border-slate-700/60 bg-slate-900/60 p-2">
      <RequestHeader
        title={`${t('toolRequest.annotateAsset')}${assetPath ? ` ${formatPath(assetPath)}` : ''}`}
        reason={reason}
      />
      {assetPath && (
        <div className="rounded border border-slate-700/60 bg-slate-950/70 px-2 py-1.5 text-[10px] text-slate-300 font-mono break-all">
          {assetPath}
        </div>
      )}
      {label && (
        <div className="text-[10px] text-slate-300">
          {t('toolResponse.labels.name')}: {label}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.box'), value: boundingBox ? 'Defined' : undefined },
          {
            label: t('toolRequest.labels.regions'),
            value: imageAnnotations ? imageAnnotations.length : undefined,
          },
          { label: t('toolRequest.labels.spans'), value: textSpans ? textSpans.length : undefined },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
        ]}
      />
    </div>
  );
});
FileAnnotateRequest.displayName = 'FileAnnotateRequest';

// p1_file_search
export const FileSearchRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const action = typeof args.action === 'string' ? args.action.toLowerCase() : undefined;
  const isSearchPaths = action === 'search_paths';
  const searchPathsIcon = isSearchPaths ? resolveSearchPathsIcon() : null;
  const pattern = typeof args.pattern === 'string' ? args.pattern : undefined;
  const filePattern = typeof args.file_pattern === 'string' ? args.file_pattern : undefined;
  const path = typeof args.path === 'string' ? args.path : undefined;
  const glob = typeof args.glob === 'string' ? args.glob : undefined;
  const type = typeof args.type === 'string' ? args.type : undefined;
  const caseSensitive = typeof args.case_sensitive === 'boolean' ? args.case_sensitive : undefined;
  const maxResults = typeof args.max_results === 'number' ? args.max_results : undefined;
  const contextLines = typeof args.context_lines === 'number' ? args.context_lines : undefined;
  const hidden = typeof args.hidden === 'boolean' ? args.hidden : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5 rounded border border-slate-800/70 bg-slate-900/60 p-2">
      {isSearchPaths && (
        <div className="flex items-center gap-1 text-[10px] text-sky-300">
          <img
            src={searchPathsIcon!}
            alt=""
            className="h-3 w-3 rounded-[2px] object-contain"
          />
          <span className="font-medium">
            {searchPathsIcon?.includes('windows') ? 'File Explorer' : 'Finder'}
          </span>
        </div>
      )}
      <RequestHeader
        title={`${t('toolRequest.searchFiles')}${path ? ` ${path}` : ''}`}
        reason={reason}
      />
      {pattern && (
        <div className="rounded border border-slate-800 bg-slate-950/70 px-2 py-1.5 text-[10px] text-slate-300 font-mono break-all">
          {pattern}
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.path'), value: path, mono: true },
          { label: t('toolRequest.labels.file'), value: filePattern, mono: true },
          { label: t('toolRequest.labels.glob'), value: glob, mono: true },
          { label: t('toolRequest.labels.type'), value: type },
          { label: t('toolRequest.labels.case'), value: caseSensitive },
          { label: t('toolRequest.labels.max'), value: maxResults },
          { label: t('toolRequest.labels.context'), value: contextLines },
          { label: t('toolRequest.labels.hidden'), value: hidden },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
        ]}
      />
    </div>
  );
});
FileSearchRequest.displayName = 'FileSearchRequest';

// p1_file_open
export const FileOpenRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const filePath = typeof args.file_path === 'string' ? args.file_path : undefined;
  const windowId = typeof args.windowId === 'string' ? args.windowId : undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5 rounded border border-amber-500/40 bg-amber-500/5 p-2">
      <RequestHeader
        title={`${t('toolRequest.openFile')}${filePath ? ` ${formatPath(filePath)}` : ''}`}
        reason={reason}
      />
      {filePath && (
        <div className="rounded border border-slate-700/60 bg-slate-950/70 px-2 py-1.5 text-[10px] text-slate-300 font-mono break-all">
          {filePath}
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
