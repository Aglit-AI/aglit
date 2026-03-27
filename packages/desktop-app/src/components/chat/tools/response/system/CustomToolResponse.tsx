import { SecureImage } from '@/components/shared/SecureMedia';
import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';

import { memo, useMemo, useState } from 'react';

import {
  AlertCircle,
  Box,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Info,
  Play,
  Search,
} from 'lucide-react';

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

/** Collapsible tool card for describe results */
const ToolCard = memo(({ tool }: { tool: CustomToolEntry }) => {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="border border-slate-700/50 rounded overflow-hidden">
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center gap-2 p-1.5 text-left hover:bg-slate-800/30 transition-colors"
      >
        {expanded ? (
          <ChevronDown size={10} className="text-slate-500 shrink-0" />
        ) : (
          <ChevronRight size={10} className="text-slate-500 shrink-0" />
        )}
        <Box size={10} className="text-sky-400 shrink-0" />
        <span className="text-[10px] font-medium text-slate-200 truncate">{tool.name}</span>
        <span className="text-[9px] text-slate-500 ml-auto shrink-0">
          {tool.actions.length} action{tool.actions.length !== 1 ? 's' : ''}
        </span>
      </button>
      {expanded && (
        <div className="px-2 pb-1.5 space-y-1 border-t border-slate-700/30">
          <div className="text-[9px] text-slate-400 mt-1">{tool.description}</div>
          <div className="flex flex-wrap gap-1">
            {tool.actions.map(action => (
              <span
                key={action}
                className="px-1.5 py-0.5 bg-slate-800 rounded text-[9px] font-mono text-slate-300"
              >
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

  // Render describe action result
  if (action === 'describe' && typedResult && 'tools' in typedResult) {
    const describeResult = typedResult as DescribeOutput;
    const tools = describeResult.tools ?? [];
    const hasMore = describeResult.hasMore ?? false;
    const totalCount = describeResult.totalCount ?? tools.length;
    const offset = describeResult.offset ?? 0;

    return (
      <div className="space-y-2">
        <div className="flex items-center gap-1.5">
          {success ? (
            <CheckCircle2 size={12} className="text-emerald-300" />
          ) : (
            <AlertCircle size={12} className="text-rose-300" />
          )}
          <Search size={12} className="text-sky-300" />
          <span className="font-medium text-[11px] text-sky-300">
            Custom Tools ({offset + 1}-{offset + tools.length} of {totalCount})
          </span>
        </div>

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
    const invokeResponseText =
      toNonEmptyString(invokeDataRecord?.inspectionSummary) ??
      toNonEmptyString(invokeDataRecord?.response) ??
      toNonEmptyString(invokeDataRecord?.message) ??
      toNonEmptyString(invokeDataRecord?.text);
    const previewImageSrc =
      resolveCustomToolImageSrc(invokeDataRecord?.screenshotSessionAssetUri) ??
      resolveCustomToolImageSrc(invokeDataRecord?.sessionAssetUri) ??
      resolveCustomToolImageSrc(invokeDataRecord?.capturePath) ??
      resolveCustomToolImageSrc(invokeDataRecord?.screenshotPath);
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
        <div className="flex items-center gap-1.5">
          {success && !invokeError ? (
            <CheckCircle2 size={12} className="text-emerald-300" />
          ) : (
            <AlertCircle size={12} className="text-rose-300" />
          )}
          <Play
            size={12}
            className={success && !invokeError ? 'text-emerald-300' : 'text-rose-300'}
          />
          <span
            className={`font-medium text-[11px] ${success && !invokeError ? 'text-emerald-300' : 'text-rose-300'}`}
          >
            {toolName ?? 'Custom Tool'}
            {success && !invokeError ? ' completed' : ' failed'}
          </span>
        </div>

        {invokeError && <div className="text-[10px] text-rose-400">{invokeError}</div>}

        {invokeResponseText && (
          <pre className="text-[10px] text-slate-300 whitespace-pre-wrap break-words">
            {invokeResponseText}
          </pre>
        )}

        {previewImageSrc && (
          <div className="rounded overflow-hidden border border-slate-700/60 bg-slate-900/70">
            <SecureImage
              src={previewImageSrc}
              alt={`${toolName ?? 'Custom tool'} screenshot`}
              className="w-full h-auto max-h-[220px] object-contain bg-slate-950"
            />
          </div>
        )}

        {attachmentLabels.length > 0 && (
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

        {invokeData !== undefined && invokeData !== null && typeof invokeData === 'object' && (
          <div className="mt-1 p-1.5 bg-slate-800/50 rounded text-[10px] max-h-[150px] overflow-y-auto">
            <pre className="text-slate-300 whitespace-pre-wrap break-words font-mono text-[9px]">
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

        {invokeData !== undefined && invokeData !== null && typeof invokeData === 'string' && (
          <div className="text-[10px] text-slate-300">{(invokeData as string).slice(0, 200)}</div>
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
        <div className="flex items-center gap-1.5">
          {success && !schemaError ? (
            <CheckCircle2 size={12} className="text-emerald-300" />
          ) : (
            <AlertCircle size={12} className="text-rose-300" />
          )}
          <Info
            size={12}
            className={success && !schemaError ? 'text-amber-300' : 'text-rose-300'}
          />
          <span
            className={`font-medium text-[11px] ${success && !schemaError ? 'text-amber-300' : 'text-rose-300'}`}
          >
            Schema: {toolName ?? 'Custom Tool'}
          </span>
        </div>

        {schemaError && <div className="text-[10px] text-rose-400">{schemaError}</div>}

        {schema && (
          <div className="mt-1 p-1.5 bg-slate-800/50 rounded text-[10px] max-h-[150px] overflow-y-auto">
            <pre className="text-slate-300 whitespace-pre-wrap break-words font-mono text-[9px]">
              {JSON.stringify(schema, null, 2).slice(0, 500)}
              {JSON.stringify(schema, null, 2).length > 500 && '...'}
            </pre>
          </div>
        )}
      </div>
    );
  }

  // Fallback for unknown actions
  return (
    <div className="flex items-center gap-1.5">
      {success ? (
        <CheckCircle2 size={12} className="text-emerald-300" />
      ) : (
        <AlertCircle size={12} className="text-rose-300" />
      )}
      <Box size={12} className={success ? 'text-slate-300' : 'text-rose-300'} />
      <span className={`font-medium text-[11px] ${success ? 'text-slate-300' : 'text-rose-300'}`}>
        {action ?? 'Custom Tool'} {success ? 'completed' : 'failed'}
      </span>
    </div>
  );
});
CustomToolResponse.displayName = 'CustomToolResponse';
