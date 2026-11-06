import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';

import { memo, useEffect, useMemo, useState } from 'react';

import { useLiveStreamStore } from '../../../../../stores/liveStreamStore';
import { AnchoredDialog } from '../../../../AnchoredDialog';
import { ExpandableSecureImage } from '../../../../shared/ExpandableSecureMedia';
import { AttachmentPill } from '../../../shared/AttachmentPill';
import { resolveToolPreviewFrame } from '../../../utils/toolPreview';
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

const MESSAGE_LIKE_FIELD_NAMES = new Set(['message', 'prompt', 'text', 'content', 'question']);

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

const resolvePreviewMessageFromFields = (previewFields: PreviewField[]): string | null =>
  previewFields
    .filter(field => {
      if (field.type === 'text' || field.type === 'markdown') {
        return true;
      }
      return field.type === 'value' && MESSAGE_LIKE_FIELD_NAMES.has(field.name.toLowerCase());
    })
    .map(field => toOptionalString(field.value))
    .find((value): value is string => Boolean(value)) ?? null;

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

const getResolvedToolId = (
  argsInput: Record<string, unknown>,
  metaInput?: Record<string, unknown> | undefined
): string => {
  return (
    toOptionalString(metaInput?.resolvedToolId) ??
    toOptionalString(metaInput?.toolName) ??
    toOptionalString(metaInput?.previewPayload && toRecord(metaInput.previewPayload)?.toolName) ??
    toOptionalString(metaInput?.preview && toRecord(metaInput.preview)?.toolName) ??
    toOptionalString(argsInput.x_aglit_tool_name) ??
    ''
  );
};

const getPreviewArgsRecord = (argsInput: Record<string, unknown>): Record<string, unknown> => {
  const payload = toRecord(argsInput.payload);
  return payload ?? argsInput;
};

const getSheetsImageRequestPreview = (
  argsInput: Record<string, unknown>,
  metaInput?: Record<string, unknown>
): { message: string; asset: PreviewAsset | null } | null => {
  if (getResolvedToolId(argsInput, metaInput).toLowerCase() !== 'custom_web_google_sheets') {
    return null;
  }
  const args = getPreviewArgsRecord(argsInput);
  if (!['insert_image', 'insert_image_in_cell'].includes(toOptionalString(args.action) ?? '')) {
    return null;
  }
  const body = toRecord(args.body) ?? args;
  const pathParams = toRecord(args.pathParams) ?? {};
  const imagePath =
    toOptionalString(body.imagePath) ??
    toOptionalString(body.screenshotPath) ??
    toOptionalString(args.imagePath) ??
    toOptionalString(args.screenshotPath);
  const sheet = toOptionalString(body.sheetName) ?? toOptionalString(args.sheetName);
  const cell =
    toOptionalString(body.cell) ??
    toOptionalString(pathParams.range) ??
    toOptionalString(args.range);
  const target = [sheet, cell].filter(Boolean).join('!') || 'the selected cell';
  const publicAccess = body.allowAnyoneWithLink === true;
  return {
    message: publicAccess
      ? `Insert screenshot into ${target}. Anyone with the link can view the uploaded image.`
      : `Private image requested for ${target}. Use workbook import to keep proof private.`,
    asset: imagePath ? { kind: 'image', url: imagePath, label: 'Screenshot to insert' } : null,
  };
};

const isViewPreviewRequest = (
  argsInput: Record<string, unknown>,
  metaInput?: Record<string, unknown> | undefined
): boolean => {
  const previewArgs = getPreviewArgsRecord(argsInput);
  const action =
    toOptionalString(previewArgs.action) ??
    toOptionalString(metaInput?.action) ??
    toOptionalString(metaInput?.previewPayload && toRecord(metaInput.previewPayload)?.action) ??
    toOptionalString(metaInput?.preview && toRecord(metaInput.preview)?.action);
  return action?.trim().toLowerCase() === 'view';
};

const resolveFallbackRequestPreviewAsset = (
  argsInput: Record<string, unknown>,
  metaInput: Record<string, unknown> | undefined,
  streams: unknown[]
): PreviewAsset | null => {
  const resolvedToolId = getResolvedToolId(argsInput, metaInput).toLowerCase();
  if (!resolvedToolId || !isViewPreviewRequest(argsInput, metaInput)) {
    return null;
  }

  const previewResolution = resolveToolPreviewFrame({
    normalizedToolId: resolvedToolId,
    args: getPreviewArgsRecord(argsInput),
    metadata: metaInput,
    executionId:
      toOptionalString(metaInput?.toolExecutionId) ??
      toOptionalString(metaInput?.toolUseId) ??
      toOptionalString(metaInput?.callId) ??
      null,
    streams: streams as Parameters<typeof resolveToolPreviewFrame>[0]['streams'],
  });
  const path = previewResolution.frame?.path;
  if (!path) {
    return null;
  }

  return {
    kind: 'image',
    url: path,
    label: previewResolution.metadataLabel ?? 'Current view',
  };
};

export const hasRenderableCustomToolRequest = (
  argsInput: Record<string, unknown>,
  metaInput?: Record<string, unknown> | undefined
): boolean => {
  if (getSheetsImageRequestPreview(argsInput, metaInput)) {
    return true;
  }
  const preview =
    toRecord(metaInput?.previewPayload) ??
    toRecord(metaInput?.preview) ??
    toRecord(argsInput.previewPayload) ??
    toRecord(argsInput.preview);
  const hasExplicitPreview = Boolean(preview);
  const previewFields = coercePreviewFields(preview?.fields);
  const previewMessage =
    toOptionalString(preview?.text) ??
    toOptionalString(preview?.markdown) ??
    toOptionalString(preview?.message);
  const previewMessageFromFields = resolvePreviewMessageFromFields(previewFields);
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

  const messagePreview = previewMessage ?? previewMessageFromFields;
  if (hasExplicitPreview && (Boolean(messagePreview) || previewAssets.length > 0)) {
    return true;
  }

  if (!isViewPreviewRequest(argsInput, metaInput)) {
    return false;
  }

  const sessionId =
    toOptionalString(metaInput?.sessionId) ??
    toOptionalString(getPreviewArgsRecord(argsInput).sessionId);
  return Boolean(sessionId && getResolvedToolId(argsInput, metaInput));
};

/** Request preview for p1_custom - renders only explicit preview presentation content */
export const CustomToolRequest = memo(({ args, _meta }: ToolRequestProps) => {
  const argsRecord = (args as Record<string, unknown>) ?? {};
  const metaRecord = toRecord(_meta) ?? undefined;
  const sheetsImagePreview = getSheetsImageRequestPreview(argsRecord, metaRecord);
  const preview =
    toRecord(metaRecord?.previewPayload) ??
    toRecord(metaRecord?.preview) ??
    toRecord(argsRecord.previewPayload) ??
    toRecord(argsRecord.preview);
  const previewFields = coercePreviewFields(preview?.fields);
  const previewEmployeeId =
    toOptionalString(metaRecord?.employeeId) ?? toOptionalString(argsRecord.employeeId);
  const previewSessionId =
    toOptionalString(metaRecord?.sessionId) ??
    toOptionalString(getPreviewArgsRecord(argsRecord).sessionId) ??
    toOptionalString(argsRecord.sessionId);
  const previewHostFileContext =
    previewEmployeeId && previewSessionId
      ? { employeeId: previewEmployeeId, sessionId: previewSessionId }
      : undefined;
  const previewMessage =
    toOptionalString(preview?.text) ??
    toOptionalString(preview?.markdown) ??
    toOptionalString(preview?.message);
  const previewMessageFromFields = resolvePreviewMessageFromFields(previewFields);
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
  const sessionStreamMap = useLiveStreamStore(state =>
    previewSessionId ? (state.streams[previewSessionId] ?? null) : null
  );
  const sessionStreams = useMemo(
    () => (sessionStreamMap ? Object.values(sessionStreamMap) : []),
    [sessionStreamMap]
  );
  const fallbackPreviewAsset = useMemo(
    () =>
      previewAssets.length === 0
        ? resolveFallbackRequestPreviewAsset(argsRecord, metaRecord, sessionStreams)
        : null,
    [argsRecord, metaRecord, previewAssets.length, sessionStreams]
  );
  const resolvedPreviewAssets: ResolvedPreviewAsset[] = [
    ...previewAssets,
    ...(sheetsImagePreview?.asset ? [sheetsImagePreview.asset] : []),
    ...(fallbackPreviewAsset ? [fallbackPreviewAsset] : []),
  ].map(asset => ({
    ...asset,
    resolvedUrl:
      resolveSessionAssetSrc([asset.url], { hostFileContext: previewHostFileContext }) ?? asset.url,
  }));
  const primaryInlinePreviewAsset =
    resolvedPreviewAssets.find(asset => asset.kind === 'image') ?? null;
  const attachmentPreviewAssets = primaryInlinePreviewAsset
    ? resolvedPreviewAssets.filter(
        asset => asset.resolvedUrl !== primaryInlinePreviewAsset.resolvedUrl
      )
    : resolvedPreviewAssets;
  const [selectedAsset, setSelectedAsset] = useState<ResolvedPreviewAsset | null>(null);

  const messagePreview = sheetsImagePreview?.message ?? previewMessage ?? previewMessageFromFields;
  const hasRenderableRequestContent = Boolean(messagePreview) || resolvedPreviewAssets.length > 0;
  const previewTitle =
    toOptionalString(metaRecord?.displayName) ??
    toOptionalString(preview?.displayName) ??
    toOptionalString(preview?.toolName) ??
    'Tool request';
  const previewReason =
    toOptionalString(metaRecord?.toolReason) ?? toOptionalString(argsRecord.x_aglit_ai_tool_reason);
  useEffect(() => {
    if (!isToolApprovalDebugEnabled()) {
      return;
    }
    const resolvedToolId =
      toOptionalString(metaRecord?.resolvedToolId) ??
      toOptionalString(preview?.toolName) ??
      toOptionalString(argsRecord.x_aglit_tool_name) ??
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
        action: toOptionalString(argsRecord.action)?.toLowerCase() ?? null,
        hasExplicitPreview: Boolean(preview),
        hasPreviewMessage: Boolean(messagePreview),
        previewMessageLength: messagePreview ? messagePreview.length : 0,
        assetCount: resolvedPreviewAssets.length,
        argsKeys: Object.keys(argsRecord).slice(0, 20),
        previewKeys: preview ? Object.keys(preview).slice(0, 20) : [],
      })}`
    );
  }, [argsRecord, messagePreview, metaRecord, preview, resolvedPreviewAssets.length]);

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
                    <ExpandableSecureImage
                      src={selectedAsset.resolvedUrl}
                      alt={getAssetDisplayName(selectedAsset)}
                      dialogTitle={getAssetDisplayName(selectedAsset)}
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
          <RequestHeader title={previewTitle} reason={previewReason} />
          {messagePreview ? (
            <pre className="max-h-[120px] overflow-y-auto whitespace-pre-wrap break-words font-sans text-[10px] text-black/70">
              {messagePreview}
            </pre>
          ) : null}
          {primaryInlinePreviewAsset ? (
            <div className="block w-full overflow-hidden rounded border border-black/10 bg-white">
              <ExpandableSecureImage
                src={primaryInlinePreviewAsset.resolvedUrl}
                alt={getAssetDisplayName(primaryInlinePreviewAsset)}
                dialogTitle={getAssetDisplayName(primaryInlinePreviewAsset)}
                className="max-h-[220px] w-full object-contain"
                loading="lazy"
              />
            </div>
          ) : null}
          {!primaryInlinePreviewAsset && attachmentPreviewAssets.length > 0
            ? renderAssetPills(attachmentPreviewAssets)
            : null}
        </div>
      ) : null}
      {renderAssetPreviewDialog()}
    </>
  );
});
CustomToolRequest.displayName = 'CustomToolRequest';
