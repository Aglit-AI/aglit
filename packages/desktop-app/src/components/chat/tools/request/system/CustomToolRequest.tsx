import { memo, useEffect, useState } from 'react';

import { resolveSessionAssetSrc } from '../../../../../utils/sessionAssetUtils';
import { AnchoredDialog } from '../../../../AnchoredDialog';
import { AttachmentPill } from '../../../shared/AttachmentPill';
import { SecureImage } from '../../../../shared/SecureMedia';
import { RequestHeader } from '../../components/BaseToolPreview';
import { ToolRequestProps } from '../../shared';

const isToolApprovalDebugEnabled = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const w = window as unknown as Record<string, unknown>;
  if (w.__AGLIT_DEBUG_TOOL_APPROVAL__ === true) {
    return true;
  }
  const flags =
    w.__AGLIT_DEBUG_FLAGS__ && typeof w.__AGLIT_DEBUG_FLAGS__ === 'object'
      ? (w.__AGLIT_DEBUG_FLAGS__ as Record<string, unknown>)
      : null;
  return flags?.toolApprovalDebugLogs === true;
};

const NO_PARAMETER_PREVIEW_ACTIONS = new Set([
  'get_history',
  'view_history',
  'list_history',
  'history',
  'get_messages',
  'view_messages',
  'list_messages',
  'get_chats',
  'list_chats',
  'get_threads',
  'list_threads',
  'get_conversation',
  'list_conversations',
  'describe',
  'get_schema',
]);

const MESSAGE_PREVIEW_ACTIONS = new Set([
  'send_message',
  'queue_message',
  'submit_prompt',
  'ask',
  'reply',
  'imagine',
  'generate_image',
  'generate_video',
]);

const toRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const toOptionalString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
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
  const direct = toOptionalString(value);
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
    toOptionalString(record.url) ??
    toOptionalString(record.uri) ??
    toOptionalString(record.src) ??
    toOptionalString(record.path) ??
    toOptionalString(record.filePath) ??
    toOptionalString(record.file_path) ??
    toOptionalString(record.imagePath) ??
    toOptionalString(record.image_path);
  if (!url) {
    return null;
  }
  const label =
    toOptionalString(record.label) ??
    toOptionalString(record.name) ??
    toOptionalString(record.fileName) ??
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
      const name = toOptionalString(record.name);
      if (!name) {
        return null;
      }
      const label = toOptionalString(record.label) ?? undefined;
      const type = toOptionalString(record.type)?.toLowerCase() ?? undefined;
      return {
        name,
        ...(label ? { label } : {}),
        ...(type ? { type } : {}),
        value: record.value,
      } as PreviewField;
    })
    .filter((field): field is PreviewField => Boolean(field));
};

const stringifyParameterValue = (value: unknown): string => {
  if (typeof value === 'string') {
    return value;
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
};

const getAssetDisplayName = (asset: ResolvedPreviewAsset): string => {
  if (asset.label && asset.label.trim().length > 0) {
    return asset.label;
  }
  const pathWithoutQuery = asset.resolvedUrl.split('?')[0];
  const fileNameCandidate = pathWithoutQuery.split(/[\\/]/).pop();
  if (fileNameCandidate && fileNameCandidate.trim().length > 0) {
    return fileNameCandidate;
  }
  return asset.resolvedUrl;
};

export const hasRenderableCustomToolRequest = (
  argsInput: Record<string, unknown>,
  metaInput?: Record<string, unknown> | undefined
): boolean => {
  const action = argsInput.action;
  const payload = toRecord(argsInput.payload);
  const normalizedAction = toOptionalString(action)?.toLowerCase() ?? null;
  const isDirectCustomAction = Boolean(
    normalizedAction &&
      normalizedAction !== 'describe' &&
      normalizedAction !== 'invoke' &&
      normalizedAction !== 'get_schema'
  );
  const limit = argsInput.limit as number | undefined;
  const offset = argsInput.offset as number | undefined;
  const hasDescribeContent =
    normalizedAction === 'describe' && (limit !== undefined || offset !== undefined);

  const preview = toRecord(metaInput?.preview) ?? toRecord(argsInput.preview);
  const hasExplicitPreview = Boolean(preview);
  const previewFields = coercePreviewFields(preview?.fields);
  const previewAction = toOptionalString(preview?.action)?.toLowerCase() ?? null;
  const previewMode = toOptionalString(preview?.previewMode)?.toLowerCase() ?? null;
  const previewMessage =
    toOptionalString(preview?.text) ??
    toOptionalString(preview?.markdown) ??
    toOptionalString(preview?.message);
  const previewMessageFromFields =
    previewFields
      .filter(field => field.type === 'text' || field.type === 'value' || field.type === 'markdown')
      .map(field => toOptionalString(field.value))
      .find((value): value is string => Boolean(value)) ?? null;
  const previewAssetsFromFields = previewFields
    .filter(field => field.type === 'asset')
    .flatMap(field => coercePreviewAssets(field.value));
  const previewAssets = (() => {
    if (previewAssetsFromFields.length > 0) {
      return previewAssetsFromFields;
    }
    const candidates: unknown[] = [preview?.asset, preview?.attachments];
    for (const candidate of candidates) {
      const assets = coercePreviewAssets(candidate);
      if (assets.length > 0) {
        return assets;
      }
    }
    return [] as PreviewAsset[];
  })();

  const payloadAction = toOptionalString(payload?.action)?.toLowerCase() ?? null;
  const effectiveAction = previewAction ?? payloadAction ?? normalizedAction;
  const shouldSuppressParameters =
    previewMode === 'none' ||
    (effectiveAction ? NO_PARAMETER_PREVIEW_ACTIONS.has(effectiveAction) : false);
  const shouldShowMessagePreview =
    hasExplicitPreview &&
    (previewMode === 'message' || (effectiveAction ? MESSAGE_PREVIEW_ACTIONS.has(effectiveAction) : false));
  const messagePreview = previewMessage ?? previewMessageFromFields;
  const shouldRenderInvokePreview = normalizedAction === 'invoke' || isDirectCustomAction;
  const parameterEntries: Array<[string, { value: unknown; type: string; label: string }]> =
    previewFields.length > 0
      ? previewFields.map(field => [
          field.name,
          {
            value: field.value,
            type: field.type ?? 'value',
            label: field.label ?? field.name,
          },
        ])
      : [];
  const visibleParameterEntries = parameterEntries.filter(([key]) => !key.startsWith('x_aglit_'));
  const hasVisibleInvokeContent =
    (shouldShowMessagePreview && Boolean(messagePreview)) ||
    (shouldShowMessagePreview && previewAssets.length > 0) ||
    (!shouldSuppressParameters && visibleParameterEntries.length > 0);

  return hasDescribeContent || (shouldRenderInvokePreview && hasExplicitPreview && hasVisibleInvokeContent);
};

/** Request preview for p1_custom - shows the action and target tool */
export const CustomToolRequest = memo(({ args, _meta }: ToolRequestProps) => {
  const action = args.action as string | undefined;
  const payload = args.payload as Record<string, unknown> | undefined;
  const normalizedAction = toOptionalString(action)?.toLowerCase() ?? null;
  const isDirectCustomAction = Boolean(
    normalizedAction &&
      normalizedAction !== 'describe' &&
      normalizedAction !== 'invoke' &&
      normalizedAction !== 'get_schema'
  );
  const limit = args.limit as number | undefined;
  const offset = args.offset as number | undefined;
  const preview = toRecord(_meta?.preview) ?? toRecord((args as Record<string, unknown>).preview);
  const previewFields = coercePreviewFields(preview?.fields);
  const previewAgentId =
    toOptionalString(_meta?.agentId) ?? toOptionalString((args as Record<string, unknown>).agentId);
  const previewSessionId =
    toOptionalString(_meta?.sessionId) ??
    toOptionalString((args as Record<string, unknown>).sessionId);
  const previewHostFileContext =
    previewAgentId && previewSessionId
      ? { agentId: previewAgentId, sessionId: previewSessionId }
      : undefined;
  const previewAction = toOptionalString(preview?.action)?.toLowerCase() ?? null;
  const previewMode = toOptionalString(preview?.previewMode)?.toLowerCase() ?? null;
  const previewMessage =
    toOptionalString(preview?.text) ??
    toOptionalString(preview?.markdown) ??
    toOptionalString(preview?.message);
  const previewMessageFromFields =
    previewFields
      .filter(field => field.type === 'text' || field.type === 'value' || field.type === 'markdown')
      .map(field => toOptionalString(field.value))
      .find((value): value is string => Boolean(value)) ?? null;
  const previewAssetsFromFields = previewFields
    .filter(field => field.type === 'asset')
    .flatMap(field => coercePreviewAssets(field.value));
  const previewAssets = (() => {
    if (previewAssetsFromFields.length > 0) {
      return previewAssetsFromFields;
    }
    const candidates: unknown[] = [preview?.asset, preview?.attachments];
    for (const candidate of candidates) {
      const assets = coercePreviewAssets(candidate);
      if (assets.length > 0) {
        return assets;
      }
    }
    return [] as PreviewAsset[];
  })();
  const resolvedPreviewAssets: ResolvedPreviewAsset[] = previewAssets.map(asset => ({
    ...asset,
    resolvedUrl:
      resolveSessionAssetSrc([asset.url], { hostFileContext: previewHostFileContext }) ?? asset.url,
  }));
  const [selectedAsset, setSelectedAsset] = useState<ResolvedPreviewAsset | null>(null);

  const payloadAction = toOptionalString(payload?.action)?.toLowerCase() ?? null;
  const effectiveAction = previewAction ?? payloadAction ?? normalizedAction;
  const shouldSuppressParameters =
    previewMode === 'none' ||
    (effectiveAction ? NO_PARAMETER_PREVIEW_ACTIONS.has(effectiveAction) : false);
  const hasExplicitPreview = Boolean(preview);
  const shouldShowMessagePreview =
    hasExplicitPreview &&
    (previewMode === 'message' || (effectiveAction ? MESSAGE_PREVIEW_ACTIONS.has(effectiveAction) : false));
  const messagePreview = previewMessage ?? previewMessageFromFields;
  const shouldRenderInvokePreview = normalizedAction === 'invoke' || isDirectCustomAction;
  const parameterEntries: Array<
    [string, { value: unknown; type: string; label: string }]
  > =
    previewFields.length > 0
      ? previewFields.map(field => [
          field.name,
          {
            value: field.value,
            type: field.type ?? 'value',
            label: field.label ?? field.name,
          },
        ])
      : [];
  const visibleParameterEntries = parameterEntries.filter(([key]) => !key.startsWith('x_aglit_'));
  const hasRenderableRequestContent = hasRenderableCustomToolRequest(
    args as Record<string, unknown>,
    (_meta as Record<string, unknown> | undefined) ?? undefined
  );
  useEffect(() => {
    if (!isToolApprovalDebugEnabled()) {
      return;
    }
    const resolvedToolId =
      toOptionalString(_meta?.resolvedToolId) ??
      toOptionalString(preview?.toolName) ??
      toOptionalString((args as Record<string, unknown>).x_aglit_tool_name) ??
      '';
    const normalizedToolId = resolvedToolId.toLowerCase();
    if (
      !normalizedToolId.includes('chatgpt') &&
      !normalizedToolId.includes('gemini') &&
      !normalizedToolId.includes('grok')
    ) {
      return;
    }
    // eslint-disable-next-line no-console
    console.warn(
      `[ToolApprovalDebug][CustomToolRequest] ${JSON.stringify({
        resolvedToolId,
        action: normalizedAction,
        hasExplicitPreview,
        previewMode,
        hasPreviewMessage: Boolean(messagePreview),
        previewMessageLength: messagePreview ? messagePreview.length : 0,
        assetCount: resolvedPreviewAssets.length,
        parameterCount: visibleParameterEntries.length,
        argsKeys: Object.keys(args as Record<string, unknown>).slice(0, 20),
        previewKeys: preview ? Object.keys(preview).slice(0, 20) : [],
      })}`
    );
  }, [
    _meta,
    args,
    hasExplicitPreview,
    messagePreview,
    normalizedAction,
    preview,
    previewMode,
    resolvedPreviewAssets.length,
    visibleParameterEntries.length,
  ]);

  const getActionColor = () => {
    switch (action) {
      case 'describe':
        return 'text-sky-300';
      case 'invoke':
        return 'text-emerald-300';
      case 'get_schema':
        return 'text-amber-300';
      default:
        return 'text-slate-300';
    }
  };

  const renderAssetPills = (assets: ResolvedPreviewAsset[]) => (
    <div className="space-y-1">
      <div className="text-slate-500 mb-0.5">{assets.length > 1 ? 'Assets:' : 'Asset:'}</div>
      <div className="-mx-1 flex overflow-x-auto pb-1">
        <div className="flex flex-nowrap items-center gap-2 px-1">
          {assets.map((asset, index) => (
            <AttachmentPill
              key={`${asset.resolvedUrl}-${index}`}
              name={getAssetDisplayName(asset)}
              title={asset.resolvedUrl}
              iconSrc={asset.kind === 'image' ? asset.resolvedUrl : undefined}
              showPreviewIcon={asset.kind === 'image'}
              onClick={() => setSelectedAsset(asset)}
            />
          ))}
        </div>
      </div>
    </div>
  );

  const renderAssetPreviewDialog = () => {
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

  return (
    <>
      {hasRenderableRequestContent ? (
        <div className="space-y-1.5">
          <RequestHeader />

          {action === 'describe' && (limit !== undefined || offset !== undefined) && (
            <div className={`text-[10px] ${getActionColor()}`}>
              {offset !== undefined && offset > 0 && <span>offset: {offset}</span>}
              {limit !== undefined && <span className="ml-2">limit: {limit}</span>}
            </div>
          )}

          {shouldRenderInvokePreview && hasExplicitPreview && (
            <div className="mt-1 p-1.5 bg-slate-800/50 rounded text-[10px]">
              <div className="max-h-[260px] overflow-y-auto pr-1 space-y-1">
                {shouldShowMessagePreview && messagePreview ? (
                  <div className="space-y-0.5">
                    <div className="text-slate-500 mb-0.5">Message:</div>
                    <pre className="whitespace-pre-wrap break-words text-slate-200 font-sans">
                      {messagePreview}
                    </pre>
                  </div>
                ) : null}
                {shouldShowMessagePreview && resolvedPreviewAssets.length > 0
                  ? renderAssetPills(resolvedPreviewAssets)
                  : null}
                {!shouldSuppressParameters && visibleParameterEntries.length > 0 ? (
                  <div className="space-y-0.5">
                    <div className="text-slate-500 mb-0.5">Parameters:</div>
                    <div className="space-y-1">
                      {visibleParameterEntries.map(([key, field]) => {
                        const renderedValue = stringifyParameterValue(field.value);
                        const usePre =
                          renderedValue.includes('\n') ||
                          field.label.toLowerCase().includes('context') ||
                          renderedValue.length > 160;
                        return (
                          <div key={key} className="space-y-0.5">
                            <span className="text-slate-400 font-mono">
                              {field.label} ({field.type}):
                            </span>
                            {usePre ? (
                              <pre className="whitespace-pre-wrap break-words rounded bg-slate-900/60 p-1 text-slate-300">
                                {renderedValue}
                              </pre>
                            ) : (
                              <span className="block text-slate-300 break-words">{renderedValue}</span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </div>
      ) : null}
      {renderAssetPreviewDialog()}
    </>
  );
});
CustomToolRequest.displayName = 'CustomToolRequest';
