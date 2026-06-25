import { useTypedTranslation } from '@/i18n';

import React, { memo, useEffect, useMemo, useState } from 'react';

import type { LiveStream, SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';
import { AlertTriangle, Loader2, Wrench } from 'lucide-react';

import {
  computeNormalizedAnnotationBox,
  extractAnnotationMetadata,
} from '../../../utils/annotationMetadata';
import { maybeRecoverMacOSPermissionFromToolError } from '../../../utils/desktopPermissionRecovery';
import { SecureImage } from '../../shared/SecureMedia';
import { doesExecutionMatchPendingApproval } from '../shared/toolPresentationModel';
import { canonicalizeToolIdentifier } from '../toolIdentifiers';
import { flattenStructuredData } from '../utils/flattenStructuredData';
import type {
  GetToolExpandedPlainText,
  GetToolResultAnnotation,
  GetToolResultContentItems,
  GetToolResultImages,
  GetToolResultText,
  RenderToolContentBlocks,
} from './textToolHelpers';
import { isBrowserToolExecution, resolveToolId } from './textToolHelpers';

interface ToolItemProps {
  execution: ToolExecutionRecord;
  toolKey: string;
  isExpanded: boolean;
  pendingToolApproval?: SessionPausedAction | null;
  onApproveTool?: (executionId: string, payload?: unknown) => Promise<void>;
  onRejectTool?: (executionId: string) => Promise<void>;
  onSetSelectedTool?: (tool: ToolExecutionRecord | null) => void;
  onToggleExpand?: () => void;
  formatTimestamp: (date: Date) => string;
  resolveStreamById?: (streamId: string) => LiveStream | null;
  inDialog?: boolean;
  forceExpanded?: boolean;
  getToolResultText: GetToolResultText;
  getToolResultContentItems: GetToolResultContentItems;
  renderToolContentBlocks: RenderToolContentBlocks;
  getToolExpandedPlainText: GetToolExpandedPlainText;
  getToolResultImages: GetToolResultImages;
  getToolResultAnnotation: GetToolResultAnnotation;
}

export const ToolItem = memo(function ToolItem({
  execution,
  toolKey,
  isExpanded,
  pendingToolApproval,
  onApproveTool,
  onRejectTool,
  onSetSelectedTool,
  onToggleExpand,
  formatTimestamp,
  resolveStreamById,
  inDialog = false,
  forceExpanded = false,
  getToolResultText,
  getToolResultContentItems,
  renderToolContentBlocks,
  getToolExpandedPlainText,
  getToolResultImages,
  getToolResultAnnotation,
}: ToolItemProps) {
  const { t } = useTypedTranslation();
  const isToolExpanded = forceExpanded || isExpanded;
  const rawArgs = execution.arguments as Record<string, unknown> | undefined;
  const normalizedId = canonicalizeToolIdentifier(execution.toolName || '');
  const action = (rawArgs?.action as string | undefined) || (execution.metadata as any)?.action;

  // For p1_avatar speak: get cleaned text from result (backend already strips markers)
  // or strip markers from raw text if result not available
  const stripNamespaceMarkers = (text: string): string => {
    if (!text || !text.includes('${')) return text;
    return text
      .replace(
        /\$\{(?:action|emotion|knowledge):[\w]+(?::[^}|]+)?(?:\s*\|\|\s*['"][^'"]+['"])?\}\s*/gi,
        ''
      )
      .replace(/\s{2,}/g, ' ')
      .trim();
  };

  const rawSpeakText =
    normalizedId === 'p1_avatar' && action === 'speak' && typeof rawArgs?.text === 'string'
      ? rawArgs.text
      : null;
  // Prefer cleaned text from result, fallback to stripping markers from raw text
  const resultText = (execution.result as any)?.text;
  const speakText = rawSpeakText
    ? typeof resultText === 'string' && resultText.trim()
      ? resultText
      : stripNamespaceMarkers(rawSpeakText)
    : null;
  const isAvatarSpeak = Boolean(speakText && speakText.trim().length > 0);
  const respondToUserText =
    normalizedId === 'p1_system' && action === 'respond_to_user'
      ? (() => {
          const fromArgs =
            typeof rawArgs?.finalMessage === 'string' ? rawArgs.finalMessage.trim() : '';
          if (fromArgs) {
            return fromArgs;
          }
          const rawResult = execution.result as Record<string, unknown> | undefined;
          const fromResult =
            rawResult && typeof rawResult.finalMessage === 'string'
              ? rawResult.finalMessage.trim()
              : '';
          return fromResult || null;
        })()
      : null;
  const isSystemRespondToUser = Boolean(respondToUserText);
  const rawToolName: string =
    isAvatarSpeak && speakText
      ? `"${speakText.trim()}"`
      : execution.presentation?.displayName || execution.toolName || 'Unnamed tool';
  const displayToolName = rawToolName.length > 28 ? `${rawToolName.slice(0, 28)}…` : rawToolName;
  const hasDetailedArgs = useMemo(() => {
    if (isAvatarSpeak) return false;
    if (rawArgs === null || rawArgs === undefined) return false;
    if (['string', 'number', 'boolean'].includes(typeof rawArgs)) return String(rawArgs).length > 0;
    if (Array.isArray(rawArgs)) return rawArgs.length > 0;
    if (typeof rawArgs === 'object') return Object.keys(rawArgs).length > 0;
    return false;
  }, [rawArgs, isAvatarSpeak]);
  const flattenedArgsLines = hasDetailedArgs ? flattenStructuredData(rawArgs, 'arguments') : [];
  const fullArgsText = flattenedArgsLines.join('\n');
  const fullToolData = (execution as any).fullToolData;
  const rawResultData = isAvatarSpeak
    ? null
    : ((fullToolData && typeof fullToolData === 'object'
        ? (fullToolData as any).response
        : undefined) ?? execution.result);
  const effectiveResultData =
    isSystemRespondToUser && respondToUserText
      ? { content: [{ type: 'text', text: respondToUserText }] }
      : rawResultData;
  const previewText = isAvatarSpeak ? speakText : getToolResultText(effectiveResultData);
  const toolContentItems = isAvatarSpeak ? [] : getToolResultContentItems(effectiveResultData);
  const previewContentItems =
    !isToolExpanded && toolContentItems.length > 0
      ? (() => {
          for (let i = toolContentItems.length - 1; i >= 0; i -= 1) {
            const candidate = toolContentItems[i];
            if (
              candidate &&
              typeof candidate === 'object' &&
              (candidate as any).type &&
              (candidate as any).type !== 'text'
            ) {
              return [candidate];
            }
          }
          return [toolContentItems[toolContentItems.length - 1]];
        })()
      : toolContentItems;
  const resultPreview = previewText;
  const expandedPlainText = getToolExpandedPlainText(
    toolContentItems,
    resultPreview,
    effectiveResultData
  );
  const rawExpandedPayload =
    (fullToolData && typeof fullToolData === 'object' ? fullToolData : undefined) ??
    rawResultData ??
    execution.result;
  const rawExpandedText = (() => {
    if (isSystemRespondToUser && respondToUserText) {
      return respondToUserText;
    }
    if (rawExpandedPayload === null || rawExpandedPayload === undefined) return null;
    if (typeof rawExpandedPayload === 'string') return rawExpandedPayload;
    try {
      // For speak tools, filter out verbose fields (phonemes, audioPath) for cleaner display
      const toolId = resolveToolId(execution);
      const toolAction = (execution.arguments as Record<string, unknown> | undefined)?.action;
      const isSpeakTool =
        (toolId === 'p1_avatar' && toolAction === 'speak') ||
        toolId === 'p1_system_speak' ||
        (toolId === 'p1_system' && toolAction === 'speak');
      if (isSpeakTool && typeof rawExpandedPayload === 'object') {
        const {
          phonemes: _phonemes,
          audioPath: _audioPath,
          ...rest
        } = rawExpandedPayload as Record<string, unknown>;
        return JSON.stringify(rest, null, 2);
      }
      return JSON.stringify(rawExpandedPayload, null, 2);
    } catch {
      return String(rawExpandedPayload);
    }
  })();

  const [showRawResponse, setShowRawResponse] = useState(false);

  const executionMetadata = (execution as any).metadata as Record<string, unknown> | undefined;
  const isTerminalTool = Boolean(executionMetadata?.isTerminalStream);
  const toolId = resolveToolId(execution);
  const toolArgs = execution.arguments as Record<string, unknown> | undefined;
  // Extract tool reason to show while executing
  const executingMessage = (() => {
    const reason =
      typeof toolArgs?.x_aglit_ai_tool_reason === 'string'
        ? toolArgs.x_aglit_ai_tool_reason.trim()
        : undefined;
    return reason || undefined;
  })();
  const terminalAction =
    (typeof toolArgs?.action === 'string' && (toolArgs.action as string)) ||
    (typeof executionMetadata?.action === 'string' && (executionMetadata.action as string)) ||
    undefined;
  const isOpenTerminalTool = toolId === 'p1_terminal' && terminalAction === 'open';
  const hasInteractiveTerminalSession =
    isTerminalTool &&
    typeof executionMetadata?.terminalSessionId === 'string' &&
    (executionMetadata.terminalSessionId as string).trim().length > 0;

  if (hasInteractiveTerminalSession && !inDialog) {
    return null;
  }

  const isRejected = execution.approvalStatus === 'rejected';
  const rejectionMessage = (() => {
    // Prefer x_aglit_ai_rejection_reason as the canonical field
    const explicitReason = (execution as any).metadata?.x_aglit_ai_rejection_reason;
    if (typeof explicitReason === 'string' && explicitReason.trim().length > 0) {
      return explicitReason;
    }
    const result = execution.result as Record<string, unknown> | undefined;
    if (result && typeof result === 'object') {
      const errorValue = 'error' in result ? result.error : undefined;
      if (typeof errorValue === 'string' && errorValue.trim().length > 0) {
        return errorValue;
      }
    }
    const metadataMessage = (execution as any).metadata?.errorMessage;
    if (typeof metadataMessage === 'string' && metadataMessage.trim().length > 0) {
      return metadataMessage;
    }
    const metadataReason = (execution as any).metadata?.reason;
    if (typeof metadataReason === 'string' && metadataReason.trim().length > 0) {
      return metadataReason;
    }
    return undefined;
  })();

  const pendingMatches = doesExecutionMatchPendingApproval(execution, pendingToolApproval);

  const hasResult = (() => {
    if (isOpenTerminalTool) return false;
    if (previewContentItems.length > 0) return true;
    if (isRejected) return Boolean(resultPreview || rejectionMessage);
    if (resultPreview) return true;
    const resultValue = rawResultData ?? execution.result;
    if (typeof resultValue === 'string') {
      const trimmed = resultValue.trim();
      if (toolContentItems.length > 0) return true;
      return trimmed.length > 0 && trimmed.toUpperCase() !== 'PENDING_APPROVAL';
    }
    if (Array.isArray(resultValue)) return resultValue.length > 0;
    if (resultValue && typeof resultValue === 'object') {
      if (Array.isArray((resultValue as any).content)) {
        return (resultValue as any).content.length > 0;
      }
      return Object.keys(resultValue as Record<string, unknown>).length > 0;
    }
    return false;
  })();

  const rawExecuting = (execution as any).metadata?.isExecuting;
  const isExecutingFlag = rawExecuting === true;
  const isExecuting = Boolean(isExecutingFlag && !isRejected);
  const awaitingApproval = Boolean(
    pendingMatches || (execution.requiresApproval && execution.approvalStatus === 'pending')
  );
  const showPendingState = awaitingApproval && !isExecuting;

  const resultContainerClass = execution.isError
    ? 'border-red-500/40 bg-red-500/15'
    : 'border-slate-700/40 bg-slate-900/40';

  const containerClass = inDialog
    ? 'px-4 py-4'
    : 'rounded-2xl border border-slate-700/60 bg-slate-800/60 px-4 py-4 shadow-[0_12px_28px_rgba(15,23,42,0.25)]';

  const renderResultContent = (): React.ReactNode => {
    if (inDialog && showRawResponse) {
      return rawExpandedText ? (
        <pre className="max-h-[16rem] overflow-x-auto overflow-y-auto whitespace-pre-wrap bg-slate-950/80 p-3 text-[11px] font-mono text-slate-100">
          {rawExpandedText}
        </pre>
      ) : (
        <span className="text-xs text-slate-500 italic">No raw result data available.</span>
      );
    }

    if (isTerminalTool && (!hasResult || showPendingState)) {
      return null;
    }

    if (isTerminalTool) {
      const meta = executionMetadata?.terminal as Record<string, unknown> | undefined;
      const rawInput = meta?.rawInputDisplay || meta?.rawInput;
      const rawOutput = meta?.rawOutput || meta?.output;

      const command = typeof rawInput === 'string' ? rawInput.trim() : null;
      const output = typeof rawOutput === 'string' ? rawOutput.trim() : null;

      if (command || output) {
        return (
          <div className="space-y-2">
            {command && (
              <div>
                <div className="text-[10px] uppercase tracking-wide text-slate-500 mb-1">Input</div>
                <pre className="whitespace-pre-wrap bg-slate-950/60 p-3 text-[11px] font-mono text-slate-300 border-l-2 border-sky-500/50">
                  <span className="text-sky-400">~ </span>
                  {command}
                </pre>
              </div>
            )}
            {output && (
              <div>
                <div className="text-[10px] uppercase tracking-wide text-slate-500 mb-1">
                  Output
                </div>
                <pre className="max-h-[16rem] overflow-x-auto overflow-y-auto whitespace-pre-wrap bg-slate-950/60 p-3 text-[11px] font-mono text-slate-200">
                  {output.length > 8000
                    ? `${output.slice(0, 8000)}\n\n... (truncated, ${((output.length - 8000) / 1024).toFixed(1)}KB more)`
                    : output}
                </pre>
              </div>
            )}
          </div>
        );
      }
    }

    if (isRejected) {
      return (
        <span className="text-xs text-rose-300">
          {rejectionMessage ?? 'Tool execution was rejected by the user.'}
        </span>
      );
    }

    if (rawExpandedText) {
      return (
        <pre className="max-h-[16rem] overflow-x-auto overflow-y-auto whitespace-pre-wrap bg-slate-950/80 p-3 text-[11px] font-mono text-slate-100">
          {rawExpandedText}
        </pre>
      );
    }

    if (expandedPlainText) {
      return (
        <pre className="max-h-48 overflow-x-auto overflow-y-auto whitespace-pre-wrap bg-slate-950/80 p-3 text-[11px] font-mono text-slate-100">
          {expandedPlainText}
        </pre>
      );
    }

    return (
      <span className="text-xs text-slate-500 italic">No additional result content recorded.</span>
    );
  };

  const previewBrowserItems = isToolExpanded
    ? []
    : previewContentItems.filter(
        contentItem =>
          contentItem && typeof contentItem === 'object' && (contentItem as any).type !== 'text'
      );
  const browserContentBlock =
    !isToolExpanded && isBrowserToolExecution(execution) && previewBrowserItems.length > 0
      ? renderToolContentBlocks(previewBrowserItems, null)
      : null;

  const toolContentBlocks = renderToolContentBlocks(toolContentItems, resultPreview);

  const toolResultImages = getToolResultImages(toolContentItems, null, resolveStreamById);
  const hasImages = toolResultImages.some(Boolean);
  const toolAnnotation = getToolResultAnnotation(toolContentItems);
  const annotationBox = computeNormalizedAnnotationBox(toolAnnotation?.box ?? null) as any;
  const annotationMetadata = extractAnnotationMetadata(toolAnnotation?.metadata);

  const isApprovalPending = pendingMatches || execution.approvalStatus === 'pending';
  const isApprovalRejected = execution.approvalStatus === 'rejected';
  const showApprovalControls = Boolean(
    pendingToolApproval &&
    pendingToolApproval.status === 'pending' &&
    execution.requiresApproval &&
    onApproveTool &&
    onRejectTool
  );

  useEffect(() => {
    if (!execution.isError) {
      return;
    }

    const errorMessage =
      resultPreview?.trim() ||
      rawExpandedText?.trim() ||
      (typeof rejectionMessage === 'string' ? rejectionMessage.trim() : '');
    if (!errorMessage) {
      return;
    }

    void maybeRecoverMacOSPermissionFromToolError(execution.toolName || '', errorMessage);
  }, [execution.isError, execution.toolName, rawExpandedText, rejectionMessage, resultPreview]);

  return (
    <div className={containerClass}>
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
        <Wrench size={12} className="text-slate-200" />
        <span className="font-semibold text-slate-200" title={rawToolName}>
          {displayToolName}
        </span>
        <span className="text-xs text-slate-500">{formatTimestamp(execution.timestamp)}</span>
        {execution.duration != null && (
          <>
            <span className="opacity-60">•</span>
            <span>{Math.round(execution.duration)}ms</span>
          </>
        )}
        {isApprovalRejected ? (
          <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-rose-200">
            {t('common.action.reject')}
          </span>
        ) : execution.isError ? (
          <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-red-200">
            {t('common.status.error')}
          </span>
        ) : showPendingState ? (
          <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-amber-200">
            {t('common.status.pending')}
          </span>
        ) : isExecuting ? (
          <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-blue-500/40 bg-blue-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-blue-200">
            <Loader2 className="h-3 w-3 animate-spin" />
            {t('common.status.running')}
          </span>
        ) : hasResult || execution.approvalStatus === 'approved' ? (
          <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-emerald-200">
            {t('common.status.completed')}
          </span>
        ) : (
          <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-slate-500/40 bg-slate-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-200">
            {t('common.status.pending')}
          </span>
        )}
      </div>

      {isAvatarSpeak && speakText && !inDialog ? (
        <div className="mt-3 rounded-lg border border-sky-500/30 bg-sky-500/5 px-3 py-2">
          <p className="whitespace-pre-wrap text-sm text-slate-200 leading-relaxed">{speakText}</p>
        </div>
      ) : null}
      {isSystemRespondToUser && respondToUserText && !inDialog ? (
        <div className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3 py-2">
          <p className="whitespace-pre-wrap text-sm text-slate-100 leading-relaxed">
            {respondToUserText}
          </p>
        </div>
      ) : null}

      <div className="mt-3 rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs text-slate-300">
        <div className="text-[11px] uppercase tracking-wide text-slate-400 mb-2">
          {t('common.toolDetail.tabs.request')}
        </div>
        {hasDetailedArgs ? (
          <pre className="whitespace-pre-wrap bg-slate-950/40 p-3 text-[11px] font-mono text-slate-200/80 max-h-60 overflow-auto">
            {fullArgsText}
          </pre>
        ) : (
          <span className="block text-[11px] text-slate-500">
            {t('common.toolDetail.noArguments')}
          </span>
        )}
      </div>

      {isExecuting ? (
        <div className="mt-3 rounded-lg border border-blue-500/40 bg-blue-500/10 px-4 py-3">
          <div className="flex items-center gap-2 text-sm text-blue-200">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>{executingMessage || 'Executing tool in background...'}</span>
          </div>
        </div>
      ) : (
        hasResult &&
        !showPendingState && (
          <div className={`mt-3 rounded-lg border ${resultContainerClass}`}>
            <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-slate-700/40">
              <span
                className={
                  execution.isError
                    ? 'text-[11px] uppercase tracking-wide text-rose-200'
                    : 'text-[11px] uppercase tracking-wide text-slate-400'
                }
              >
                Result
              </span>
              {inDialog && (
                <button
                  type="button"
                  className="text-[11px] uppercase tracking-wide text-slate-400 hover:text-slate-200"
                  onClick={() => setShowRawResponse(!showRawResponse)}
                >
                  {showRawResponse ? 'Show Markdown' : 'Show Raw'}
                </button>
              )}
            </div>
            <div className={`px-4 py-3 ${inDialog ? 'max-h-[30vh] overflow-y-auto' : ''}`}>
              <div className="text-sm text-slate-200">{renderResultContent()}</div>
            </div>
          </div>
        )
      )}

      {browserContentBlock}

      {toolContentBlocks && isToolExpanded && (
        <div className="mt-3 space-y-3">
          {Array.isArray(toolContentBlocks)
            ? (toolContentBlocks as React.ReactNode[])
            : [toolContentBlocks]}
        </div>
      )}

      {hasImages && annotationBox && annotationMetadata && (
        <div className="mt-3 rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs text-slate-300">
          <div className="text-[11px] uppercase tracking-wide text-slate-400 mb-2">Annotations</div>
          <div className="space-y-2">
            <div>
              <div className="text-[11px] uppercase tracking-wide text-slate-500">Bounding Box</div>
              <div className="text-[11px] text-slate-300">
                x: {annotationBox.x.toFixed(2)}, y: {annotationBox.y.toFixed(2)}, w:{' '}
                {annotationBox.width.toFixed(2)}, h: {annotationBox.height.toFixed(2)}
              </div>
            </div>
            {annotationMetadata && Object.keys(annotationMetadata).length > 0 && (
              <div>
                <div className="text-[11px] uppercase tracking-wide text-slate-500">Metadata</div>
                <pre className="whitespace-pre-wrap bg-slate-950/40 p-3 text-[11px] font-mono text-slate-200/80 max-h-40 overflow-auto">
                  {JSON.stringify(annotationMetadata, null, 2)}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}

      {showApprovalControls && !isApprovalPending && !isApprovalRejected && (
        <div className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2">
          <div className="flex items-center gap-2 text-[11px] uppercase tracking-wide text-amber-400">
            <AlertTriangle size={12} />
            <span>Approval required</span>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-200">
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded border border-emerald-500/50 bg-emerald-500/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-emerald-100 hover:border-emerald-400 hover:text-white"
              onClick={() => onApproveTool?.(execution.id as string)}
            >
              Approve
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded border border-rose-500/50 bg-rose-500/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-rose-100 hover:border-rose-400 hover:text-white"
              onClick={() => onRejectTool?.(execution.id as string)}
            >
              Reject
            </button>
          </div>
        </div>
      )}

      {showPendingState && isApprovalPending && pendingToolApproval && (
        <div className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2">
          <div className="flex items-center gap-2 text-[11px] uppercase tracking-wide text-amber-400">
            <AlertTriangle size={12} />
            <span>Awaiting approval</span>
          </div>
          {pendingToolApproval.message && (
            <p className="mt-2 text-xs text-amber-100">{pendingToolApproval.message}</p>
          )}
          <div className="mt-2 flex items-center gap-2 text-[11px] text-amber-200">
            <span>Action:</span>
            <span className="font-semibold">{pendingToolApproval.id}</span>
          </div>
        </div>
      )}

      {toolResultImages.length > 0 && (
        <div className="mt-3 flex gap-3 overflow-x-auto scrollbar-thin scrollbar-thumb-slate-700/40 scrollbar-track-transparent">
          {toolResultImages.map((img, idx) => {
            if (!img) return null;
            return (
              <div
                key={`${toolKey}-img-${idx}`}
                className="relative overflow-hidden rounded-xl border border-slate-700/60 bg-slate-900/50"
              >
                <SecureImage
                  src={img.src}
                  alt={img.alt}
                  className="h-48 w-80 object-cover"
                  onSignedUrlReady={() => {}}
                />
                {annotationBox && (
                  <div
                    className="absolute border-2 border-amber-400/80 bg-amber-400/10"
                    style={{
                      top: `${annotationBox.y * 100}%`,
                      left: `${annotationBox.x * 100}%`,
                      width: `${annotationBox.width * 100}%`,
                      height: `${annotationBox.height * 100}%`,
                    }}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}

      {!inDialog && (onToggleExpand || onSetSelectedTool) ? (
        <div className="mt-3 flex items-center gap-2">
          {onToggleExpand ? (
            <button
              type="button"
              className="text-xs text-slate-400 underline underline-offset-4 hover:text-slate-200"
              onClick={onToggleExpand}
            >
              {isToolExpanded ? 'Collapse' : 'Expand'}
            </button>
          ) : null}
          {onSetSelectedTool ? (
            <button
              type="button"
              className="text-xs text-sky-400 underline underline-offset-4 hover:text-sky-300"
              onClick={() => onSetSelectedTool(execution)}
            >
              View details
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});

ToolItem.displayName = 'ToolItem';

// Re-export helpers for backwards compatibility
export {
  getToolResultTextDefault,
  getToolResultContentItemsDefault,
  renderToolContentBlocksDefault,
  getToolExpandedPlainTextDefault,
  getToolResultImagesDefault,
  getToolResultAnnotationDefault,
  resolveFormattedToolReason,
  resolveToolId,
  isBrowserToolExecution,
  resolveStreamForExecution,
  summarizeUserAction,
} from './textToolHelpers';
