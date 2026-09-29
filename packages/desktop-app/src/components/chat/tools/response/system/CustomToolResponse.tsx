import { SecureImage, resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { useProviderSettingsStore } from '@/stores/providerSettingsStore';

import { memo, useMemo, useState } from 'react';

import {
  AlertCircle,
  Box,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Info,
  Play,
  Search,
} from 'lucide-react';

import { AnchoredDialog } from '../../../../AnchoredDialog';
import { AttachmentPill } from '../../../shared/AttachmentPill';
import { useIsTimelineToolPreview } from '../../../tool-previews/TimelineToolPreviewContext';
import { readableToolSummary } from '../../../tool-previews/readable-tool-summary';
import { ToolPreviewHeader } from '../../components/ToolPreviewHeader';
import { ToolResponseProps, extractTypedOutput } from '../../shared';

/** Tool entry from describe action */
interface CustomToolEntry {
  id: string;
  name: string;
  description: string;
  actions: string[];
}

/** Output from p1_custom describe action */
interface DescribeOutput {
  action: 'describe';
  success: boolean;
  description?: string;
  tools?: CustomToolEntry[];
  totalCount?: number;
  limit?: number;
  offset?: number;
  hasMore?: boolean;
}

/** Output from p1_custom invoke action */
interface InvokeOutput {
  action: 'invoke';
  success: boolean;
  x_aglit_tool_name?: string;
  result?: unknown;
  error?: string;
}

/** Output from p1_custom get_schema action */
interface GetSchemaOutput {
  action: 'get_schema';
  success: boolean;
  x_aglit_tool_name?: string;
  schema?: Record<string, unknown>;
  error?: string;
}

type CustomToolOutput = DescribeOutput | InvokeOutput | GetSchemaOutput;

const stripToolExecutionIdSuffix = (value: string): string =>
  value.replace(/\n\n\[Tool Execution ID: [^\]]+\]$/, '');

const toNonEmptyString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const toRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const toAttachmentLabel = (value: unknown): string | null => {
  const direct = toNonEmptyString(value);
  if (direct) {
    return direct;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  return (
    toNonEmptyString(record.label) ??
    toNonEmptyString(record.name) ??
    toNonEmptyString(record.fileName) ??
    toNonEmptyString(record.url) ??
    toNonEmptyString(record.path) ??
    null
  );
};

const resolveCustomToolImageSrc = (value: unknown): string | null => {
  const direct = toNonEmptyString(value);
  if (!direct) {
    return null;
  }
  if (/^https?:\/\//i.test(direct) || /^data:image\//i.test(direct) || direct.startsWith('/')) {
    return direct;
  }
  return resolveSessionAssetSrc([direct]) ?? null;
};

type PreviewAsset = {
  kind: 'image' | 'file';
  url: string;
  label?: string;
};

type PreviewField = {
  name: string;
  label?: string;
  type?: string;
  value: unknown;
};

type ResolvedPreviewAsset = PreviewAsset & { resolvedUrl: string };

const coercePreviewAsset = (value: unknown): PreviewAsset | null => {
  const direct = toNonEmptyString(value);
  if (direct) {
    return {
      kind: /\.(png|jpe?g|gif|webp|bmp|svg|heic|heif|avif|tiff?)($|[?#])/i.test(direct)
        ? 'image'
        : 'file',
      url: direct,
    };
  }

  if (Array.isArray(value)) {
    for (const entry of value) {
      const resolved = coercePreviewAsset(entry);
      if (resolved) {
        return resolved;
      }
    }
    return null;
  }

  const record = toRecord(value);
  if (!record) {
    return null;
  }
  const url =
    toNonEmptyString(record.url) ??
    toNonEmptyString(record.uri) ??
    toNonEmptyString(record.src) ??
    toNonEmptyString(record.path) ??
    toNonEmptyString(record.filePath) ??
    toNonEmptyString(record.file_path) ??
    toNonEmptyString(record.imagePath) ??
    toNonEmptyString(record.image_path);
  if (!url) {
    return null;
  }
  const label =
    toNonEmptyString(record.label) ??
    toNonEmptyString(record.name) ??
    toNonEmptyString(record.fileName) ??
    undefined;
  return {
    kind: /\.(png|jpe?g|gif|webp|bmp|svg|heic|heif|avif|tiff?)($|[?#])/i.test(url)
      ? 'image'
      : 'file',
    url,
    ...(label ? { label } : {}),
  };
};

const coercePreviewAssets = (value: unknown): PreviewAsset[] => {
  if (Array.isArray(value)) {
    const assets: PreviewAsset[] = [];
    for (const entry of value) {
      assets.push(...coercePreviewAssets(entry));
    }
    const deduped = new Map<string, PreviewAsset>();
    assets.forEach(asset => {
      if (!deduped.has(asset.url)) {
        deduped.set(asset.url, asset);
      }
    });
    return Array.from(deduped.values());
  }
  const asset = coercePreviewAsset(value);
  return asset ? [asset] : [];
};

const coercePreviewFields = (value: unknown): PreviewField[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map(entry => {
      const record = toRecord(entry);
      if (!record) {
        return null;
      }
      const name = toNonEmptyString(record.name);
      if (!name) {
        return null;
      }
      const label = toNonEmptyString(record.label) ?? undefined;
      const type = toNonEmptyString(record.type)?.toLowerCase() ?? undefined;
      return {
        name,
        ...(label ? { label } : {}),
        ...(type ? { type } : {}),
        value: record.value,
      } as PreviewField;
    })
    .filter((field): field is PreviewField => Boolean(field));
};

// Inspect the original asset URI: session/file attachments may resolve to HTTPS too.
const getExternalAssetUrl = (asset: ResolvedPreviewAsset): URL | null => {
  if (!/^https?:\/\//i.test(asset.url)) return null;
  try {
    const url = new URL(asset.url);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
};

const getAssetDisplayName = (asset: ResolvedPreviewAsset): string => {
  if (asset.label && asset.label.trim().length > 0 && !/^(url|link)$/i.test(asset.label.trim())) {
    return asset.label;
  }
  const destination = getExternalAssetUrl(asset);
  if (destination) {
    if (
      destination.hostname === 'docs.google.com' &&
      destination.pathname.startsWith('/spreadsheets/')
    ) {
      return 'Open Google Sheet';
    }
    return `Open ${destination.hostname}`;
  }
  const pathWithoutQuery = asset.resolvedUrl.split('?')[0];
  const fileNameCandidate = pathWithoutQuery.split(/[\\/]/).pop();
  if (fileNameCandidate && fileNameCandidate.trim().length > 0) {
    return fileNameCandidate;
  }
  return asset.resolvedUrl;
};

const resolveStructuredPreview = (
  previewValue: unknown,
  options?: { agentId?: string | null; sessionId?: string | null }
): { messagePreview: string | null; assets: ResolvedPreviewAsset[] } | null => {
  const preview = toRecord(previewValue);
  if (!preview) {
    return null;
  }
  const previewFields = coercePreviewFields(preview.fields);
  const previewMessage =
    toNonEmptyString(preview.text) ??
    toNonEmptyString(preview.markdown) ??
    toNonEmptyString(preview.message);
  const previewMessageFromFields =
    previewFields
      .filter(field => field.type === 'text' || field.type === 'value' || field.type === 'markdown')
      .map(field => toNonEmptyString(field.value))
      .find((value): value is string => Boolean(value)) ?? null;
  const previewAssetsFromFields = previewFields
    .filter(field => field.type === 'asset')
    .flatMap(field => coercePreviewAssets(field.value));
  const previewAssets = (() => {
    if (previewAssetsFromFields.length > 0) {
      return previewAssetsFromFields;
    }
    const candidates: unknown[] = [preview.asset, preview.attachments];
    for (const candidate of candidates) {
      const assets = coercePreviewAssets(candidate);
      if (assets.length > 0) {
        return assets;
      }
    }
    return [] as PreviewAsset[];
  })();

  const hostFileContext =
    options?.agentId && options?.sessionId
      ? { agentId: options.agentId, sessionId: options.sessionId }
      : undefined;
  const assets: ResolvedPreviewAsset[] = previewAssets.map(asset => ({
    ...asset,
    resolvedUrl: resolveSessionAssetSrc([asset.url], { hostFileContext }) ?? asset.url,
  }));
  const messagePreview = previewMessage ?? previewMessageFromFields;
  if (!messagePreview && assets.length === 0) {
    return null;
  }
  return { messagePreview, assets };
};

const resolveGenericCustomToolPreviewImage = (
  payload: Record<string, unknown> | null | undefined
): string | null => {
  if (!payload) {
    return null;
  }
  return (
    resolveCustomToolImageSrc(payload.screenshotSessionAssetUri) ??
    resolveCustomToolImageSrc(payload.sessionAssetUri) ??
    resolveCustomToolImageSrc(payload.capturePath) ??
    resolveCustomToolImageSrc(payload.screenshotPath) ??
    resolveCustomToolImageSrc(payload.thumbnailPath) ??
    null
  );
};

const previewTextClassName = 'text-[10px] text-slate-700 whitespace-pre-wrap break-words';
const previewImageFrameClassName =
  'rounded overflow-hidden border border-slate-200 bg-white shadow-sm';
const previewImageClassName = 'w-full h-auto max-h-[220px] object-contain bg-white';
const previewJsonFrameClassName =
  'mt-1 rounded border border-slate-200 bg-white p-1.5 text-[10px] shadow-sm max-h-[150px] overflow-y-auto';
const previewJsonTextClassName =
  'text-slate-700 whitespace-pre-wrap break-words font-mono text-[9px]';

/** Collapsible tool card for describe results */
const ToolCard = memo(({ tool }: { tool: CustomToolEntry }) => {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="overflow-hidden rounded border border-black/10 bg-white/45 text-black">
      <button
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-center gap-2 p-1.5 text-left transition-colors hover:bg-black/5"
      >
        {expanded ? (
          <ChevronDown size={10} className="shrink-0 text-black/55" />
        ) : (
          <ChevronRight size={10} className="shrink-0 text-black/55" />
        )}
        <Box size={10} className="shrink-0 text-black" />
        <span className="truncate text-[10px] font-medium text-black">{tool.name}</span>
        <span className="ml-auto shrink-0 text-[9px] text-black/55">
          {tool.actions.length} action{tool.actions.length !== 1 ? 's' : ''}
        </span>
      </button>
      {expanded && (
        <div className="space-y-1 border-t border-black/10 px-2 pb-1.5">
          <div className="mt-1 text-[9px] text-black/65">{tool.description}</div>
          <div className="flex flex-wrap gap-1">
            {tool.actions.map(action => (
              <span key={action} className="font-mono text-[9px] text-black/55">
                {action}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
});
ToolCard.displayName = 'ToolCard';

/** Response preview for p1_custom */
export const CustomToolResponse = memo(({ args, result, isError, _meta }: ToolResponseProps) => {
  const developerModeEnabled = useProviderSettingsStore(state => state.developerModeEnabled);
  const isTimelinePreview = useIsTimelineToolPreview();
  const showRawDetails = developerModeEnabled && !isTimelinePreview;
  const [selectedAsset, setSelectedAsset] = useState<ResolvedPreviewAsset | null>(null);
  const typedResult = useMemo(() => {
    const customToolOutput =
      _meta &&
      typeof _meta === 'object' &&
      _meta.customToolOutput &&
      typeof _meta.customToolOutput === 'object'
        ? (_meta.customToolOutput as CustomToolOutput)
        : null;
    if (customToolOutput && 'action' in customToolOutput) {
      return customToolOutput;
    }

    // Try extracting from _meta first
    const metaResult = extractTypedOutput<CustomToolOutput>(result, _meta);
    if (metaResult && typeof metaResult === 'object' && 'action' in metaResult) {
      return metaResult;
    }

    if (typeof result === 'string') {
      try {
        const parsed = JSON.parse(stripToolExecutionIdSuffix(result));
        if (
          parsed &&
          typeof parsed === 'object' &&
          'action' in (parsed as Record<string, unknown>)
        ) {
          return parsed as CustomToolOutput;
        }
      } catch {
        // Keep fallback behavior when result is non-JSON text.
      }
    }

    // Fallback to result directly
    if (result && typeof result === 'object') {
      return result as CustomToolOutput;
    }
    return null;
  }, [result, _meta]);

  const action = typedResult?.action ?? (args.action as string | undefined);
  const success = !isError && typedResult?.success !== false;
  const previewAgentId =
    toNonEmptyString(_meta?.agentId) ?? toNonEmptyString((args as Record<string, unknown>).agentId);
  const previewSessionId =
    toNonEmptyString(_meta?.sessionId) ??
    toNonEmptyString((args as Record<string, unknown>).sessionId);

  const renderStructuredPreview = (
    preview: { messagePreview: string | null; assets: ResolvedPreviewAsset[] } | null,
    options?: { omitImages?: boolean }
  ) => {
    if (!preview) {
      return null;
    }
    const imageAssets = options?.omitImages
      ? []
      : preview.assets.filter(asset => asset.kind === 'image').slice(0, 1);
    const fileAssets = preview.assets.filter(asset => asset.kind !== 'image');
    const shouldHideText = imageAssets.length > 0;

    return (
      <>
        {!shouldHideText && preview.messagePreview ? (
          <pre className={previewTextClassName}>{preview.messagePreview}</pre>
        ) : null}

        {imageAssets.length > 0 ? (
          <div className="space-y-2">
            {imageAssets.map(asset => (
              <button
                key={asset.resolvedUrl}
                type="button"
                onClick={() => setSelectedAsset(asset)}
                className={`block w-full ${previewImageFrameClassName}`}
              >
                <SecureImage
                  src={asset.resolvedUrl}
                  alt={getAssetDisplayName(asset)}
                  className={previewImageClassName}
                />
              </button>
            ))}
          </div>
        ) : null}

        {!shouldHideText && fileAssets.length > 0 ? (
          <div className="space-y-1">
            <div className="-mx-1 flex overflow-x-auto pb-1">
              <div className="flex flex-nowrap items-center gap-2 px-1">
                {fileAssets.map(asset =>
                  getExternalAssetUrl(asset) ? (
                    <a
                      key={asset.resolvedUrl}
                      href={asset.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={asset.resolvedUrl}
                      onClick={event => event.stopPropagation()}
                      className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-sky-700 hover:bg-sky-50"
                    >
                      <ExternalLink size={12} className="shrink-0" />
                      <span className="max-w-[18rem] truncate">{getAssetDisplayName(asset)}</span>
                    </a>
                  ) : (
                    <AttachmentPill
                      key={asset.resolvedUrl}
                      name={getAssetDisplayName(asset)}
                      title={asset.resolvedUrl}
                      onClick={() => setSelectedAsset(asset)}
                    />
                  )
                )}
              </div>
            </div>
          </div>
        ) : null}
      </>
    );
  };

  const renderSelectedAssetDialog = () => {
    if (!selectedAsset) {
      return null;
    }
    return (
      <div className="fixed inset-0 z-[100025]">
        <button
          type="button"
          className="absolute inset-0 bg-slate-950/62 backdrop-blur-[2px] transition-opacity"
          aria-label="Close attachment preview"
          onClick={() => setSelectedAsset(null)}
        />
        <div className="relative flex h-full items-center justify-center px-3 py-4 sm:px-6 sm:py-8 pointer-events-none">
          <div className="pointer-events-auto">
            <AnchoredDialog
              isOpen={true}
              onClose={() => setSelectedAsset(null)}
              title={getAssetDisplayName(selectedAsset)}
              widthClassName="w-[min(88vw,56rem)]"
              className="flex max-h-[82vh] min-h-[20rem] flex-col"
              bodyClassName="flex-1 min-h-0 overflow-hidden px-3 pb-3 pt-2"
              compact={true}
              uniformSurface={true}
            >
              <div className="flex h-full min-h-0 flex-col">
                <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto rounded-lg border border-slate-700/70 bg-slate-950/75 p-2">
                  {selectedAsset.kind === 'image' ? (
                    <SecureImage
                      src={selectedAsset.resolvedUrl}
                      alt={getAssetDisplayName(selectedAsset)}
                      className="w-full max-h-[64vh] object-contain"
                      loading="lazy"
                    />
                  ) : (
                    <a
                      href={selectedAsset.resolvedUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[11px] text-sky-300 underline break-all"
                    >
                      {selectedAsset.resolvedUrl}
                    </a>
                  )}
                </div>
              </div>
            </AnchoredDialog>
          </div>
        </div>
      </div>
    );
  };

  // Render describe action result
  if (action === 'describe' && typedResult && 'tools' in typedResult) {
    const describeResult = typedResult as DescribeOutput;
    const tools = describeResult.tools ?? [];
    const hasMore = describeResult.hasMore ?? false;
    const totalCount = describeResult.totalCount ?? tools.length;
    const offset = describeResult.offset ?? 0;

    return (
      <div className="space-y-2">
        <ToolPreviewHeader
          icon={success ? <Search size={12} /> : <AlertCircle size={12} />}
          title={`Custom Tools (${offset + 1}-${offset + tools.length} of ${totalCount})`}
          tone={success ? 'default' : 'error'}
        />

        {tools.length > 0 && (
          <div className="space-y-1 max-h-[200px] overflow-y-auto pr-1">
            {tools.map(tool => (
              <ToolCard key={tool.id} tool={tool} />
            ))}
          </div>
        )}

        {hasMore && (
          <div className="text-[9px] text-slate-500 italic">
            Use offset={offset + tools.length} to see more tools
          </div>
        )}
      </div>
    );
  }

  // Render invoke action result
  if (action === 'invoke') {
    const invokeResult = typedResult as InvokeOutput | null;
    const toolName = invokeResult?.x_aglit_tool_name ?? (args.x_aglit_tool_name as string);
    const invokeError = invokeResult?.error;
    const invokeData = invokeResult?.result;
    const invokeDataRecord =
      invokeData && typeof invokeData === 'object' && !Array.isArray(invokeData)
        ? (invokeData as Record<string, unknown>)
        : null;
    const structuredPreview = resolveStructuredPreview(
      invokeDataRecord?.previewPayload ??
        invokeDataRecord?.preview ??
        _meta?.previewPayload ??
        _meta?.preview,
      {
        agentId: previewAgentId,
        sessionId: previewSessionId,
      }
    );
    const invokeResponseText = readableToolSummary(invokeData);
    const previewImageSrc =
      resolveCustomToolImageSrc(invokeDataRecord?.screenshotSessionAssetUri) ??
      resolveCustomToolImageSrc(invokeDataRecord?.sessionAssetUri) ??
      resolveCustomToolImageSrc(invokeDataRecord?.capturePath) ??
      resolveCustomToolImageSrc(invokeDataRecord?.screenshotPath);
    const shouldHideTextForInvoke = Boolean(
      structuredPreview?.assets.some(asset => asset.kind === 'image') || previewImageSrc
    );
    const structuredPreviewHasImage = Boolean(
      structuredPreview?.assets.some(asset => asset.kind === 'image')
    );
    const attachmentCandidates = Array.isArray(invokeDataRecord?.attachments)
      ? (invokeDataRecord?.attachments as unknown[])
      : Array.isArray(invokeDataRecord?.assets)
        ? (invokeDataRecord?.assets as unknown[])
        : [];
    const attachmentLabels = attachmentCandidates
      .map(toAttachmentLabel)
      .filter((value): value is string => Boolean(value));

    return (
      <div className="space-y-1.5">
        <ToolPreviewHeader
          icon={<Play size={12} />}
          title={`${toolName ?? 'Custom Tool'}${success && !invokeError ? ' Completed' : ' Failed'}`}
          tone={success && !invokeError ? 'success' : 'error'}
        />

        {invokeError && <div className="text-[10px] text-rose-400">{invokeError}</div>}

        {!shouldHideTextForInvoke && invokeResponseText && (
          <pre className={previewTextClassName}>{invokeResponseText}</pre>
        )}

        {previewImageSrc && !structuredPreviewHasImage && (
          <div className={previewImageFrameClassName}>
            <SecureImage
              src={previewImageSrc}
              alt={`${toolName ?? 'Custom tool'} screenshot`}
              className={previewImageClassName}
            />
          </div>
        )}

        {structuredPreview
          ? renderStructuredPreview(structuredPreview, {
              omitImages: Boolean(previewImageSrc && !structuredPreviewHasImage),
            })
          : null}

        {!shouldHideTextForInvoke && attachmentLabels.length > 0 && (
          <div className="space-y-1">
            <div className="text-[9px] text-slate-500">Attachments</div>
            <div className="flex flex-wrap gap-1">
              {attachmentLabels.slice(0, 6).map(label => (
                <span
                  key={label}
                  className="px-1.5 py-0.5 bg-slate-800 rounded text-[9px] text-slate-300"
                  title={label}
                >
                  {label}
                </span>
              ))}
            </div>
          </div>
        )}

        {showRawDetails &&
          !shouldHideTextForInvoke &&
          invokeData !== undefined &&
          invokeData !== null &&
          typeof invokeData === 'object' && (
            <div className={previewJsonFrameClassName}>
              <pre className={previewJsonTextClassName}>
                {(() => {
                  const json = JSON.stringify(invokeData, null, 2);
                  return (
                    <>
                      {json.slice(0, 500)}
                      {json.length > 500 && '...'}
                    </>
                  );
                })()}
              </pre>
            </div>
          )}

        {showRawDetails &&
          !shouldHideTextForInvoke &&
          invokeData !== undefined &&
          invokeData !== null &&
          typeof invokeData === 'string' && (
            <div className="text-[10px] text-slate-700">{(invokeData as string).slice(0, 200)}</div>
          )}
      </div>
    );
  }

  // Render get_schema action result
  if (action === 'get_schema') {
    const schemaResult = typedResult as GetSchemaOutput | null;
    const toolName = schemaResult?.x_aglit_tool_name ?? (args.x_aglit_tool_name as string);
    const schema = schemaResult?.schema;
    const schemaError = schemaResult?.error;

    return (
      <div className="space-y-1.5">
        <ToolPreviewHeader
          icon={<Info size={12} />}
          title={`Schema: ${toolName ?? 'Custom Tool'}`}
          tone={success && !schemaError ? 'default' : 'error'}
        />

        {schemaError && <div className="text-[10px] text-rose-400">{schemaError}</div>}

        {showRawDetails && schema && (
          <div className={previewJsonFrameClassName}>
            <pre className={previewJsonTextClassName}>
              {JSON.stringify(schema, null, 2).slice(0, 500)}
              {JSON.stringify(schema, null, 2).length > 500 && '...'}
            </pre>
          </div>
        )}
      </div>
    );
  }

  // Fallback for unknown actions
  const genericResultRecord =
    typedResult && typeof typedResult === 'object' && !Array.isArray(typedResult)
      ? (typedResult as unknown as Record<string, unknown>)
      : null;
  const structuredPreview = resolveStructuredPreview(
    genericResultRecord?.previewPayload ??
      genericResultRecord?.preview ??
      _meta?.previewPayload ??
      _meta?.preview,
    {
      agentId: previewAgentId,
      sessionId: previewSessionId,
    }
  );
  const genericPreviewImageSrc = resolveGenericCustomToolPreviewImage(genericResultRecord);
  const genericSummary = readableToolSummary(genericResultRecord);
  const shouldHideGenericText = Boolean(
    structuredPreview?.assets.some(asset => asset.kind === 'image') || genericPreviewImageSrc
  );
  const genericStructuredPreviewHasImage = Boolean(
    structuredPreview?.assets.some(asset => asset.kind === 'image')
  );

  return (
    <div className="space-y-1.5">
      <ToolPreviewHeader
        icon={<Box size={12} />}
        title={`${action ?? 'Custom Tool'} ${success ? 'Completed' : 'Failed'}`}
        tone={success ? 'success' : 'error'}
      />

      {!shouldHideGenericText &&
        genericSummary &&
        genericSummary.trim() !== structuredPreview?.messagePreview?.trim() && (
          <pre className={previewTextClassName}>{genericSummary}</pre>
        )}

      {genericPreviewImageSrc && !genericStructuredPreviewHasImage && (
        <div className={previewImageFrameClassName}>
          <SecureImage
            src={genericPreviewImageSrc}
            alt={`${action ?? 'Custom tool'} screenshot`}
            className={previewImageClassName}
          />
        </div>
      )}

      {structuredPreview
        ? renderStructuredPreview(structuredPreview, {
            omitImages: Boolean(genericPreviewImageSrc && !genericStructuredPreviewHasImage),
          })
        : null}
      {renderSelectedAssetDialog()}
    </div>
  );
});
CustomToolResponse.displayName = 'CustomToolResponse';
