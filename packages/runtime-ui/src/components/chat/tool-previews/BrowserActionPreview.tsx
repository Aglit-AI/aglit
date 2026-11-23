import { memo } from 'react';

import { Globe } from 'lucide-react';

import { type ToolResponseProps, extractTypedOutput } from '../tools/shared';
import { ScreenshotPreview } from './screenshot-preview';

const textValue = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value : undefined;

export const BrowserActionPreview = memo(
  ({
    args,
    result,
    _meta,
    isError,
    showResponse = false,
    screenshotUrl,
  }: ToolResponseProps & {
    showResponse?: boolean;
    screenshotUrl?: string;
  }) => {
    const output = showResponse ? extractTypedOutput<Record<string, unknown>>(result, _meta) : null;
    const failed = isError || output?.success === false || output?.isError === true;
    const action = textValue(args.action) ?? textValue(args.operation);
    const url = textValue(output?.url) ?? textValue(args.url);
    const tab = args.tabId ?? args.tabIndex;
    const target = textValue(args.selector) ?? textValue(args.name) ?? textValue(args.ref);
    const steps = Array.isArray(args.steps) ? args.steps : null;
    const resultRecord =
      result && typeof result === 'object' ? (result as Record<string, unknown>) : null;
    const content = Array.isArray(resultRecord?.content) ? resultRecord.content : [];
    const resultText = content
      .filter((item): item is { type: 'text'; text: string } =>
        Boolean(
          item && typeof item === 'object' && item.type === 'text' && typeof item.text === 'string'
        )
      )
      .map(item => item.text)
      .filter(text => !text.startsWith('[Tool Execution ID:'))
      .join('\n');
    const summary =
      textValue(output?.error) ??
      textValue(output?.message) ??
      textValue(output?.title) ??
      textValue(output?.text) ??
      textValue(output?.visibleText) ??
      textValue(resultText) ??
      (typeof result === 'string' ? textValue(result) : undefined);
    return (
      <ScreenshotPreview
        title="Browser"
        icon={<Globe size={12} />}
        reason={textValue(args.x_aglit_ai_tool_reason)}
        screenshotUrl={screenshotUrl}
      >
        <div
          className="min-w-0 space-y-1 rounded-md border tool-preview-border tool-preview-raised px-2 py-1.5 text-[10px] leading-[14px]"
          data-browser-action-preview
        >
          {action ? (
            <div className="break-words font-medium">Action: {action.replace(/_/g, ' ')}</div>
          ) : null}
          {url ? <div className="break-words tool-preview-text">{url}</div> : null}
          {tab !== undefined && tab !== null ? (
            <div className="break-words tool-preview-secondary">Tab: {String(tab)}</div>
          ) : null}
          {target ? <div className="break-words tool-preview-text">Target: {target}</div> : null}
          {textValue(args.role) ? (
            <div className="break-words tool-preview-secondary">Role: {args.role}</div>
          ) : null}
          {textValue(args.search) ? (
            <div className="break-words tool-preview-text">Filter: {args.search}</div>
          ) : null}
          {Array.isArray(args.levels) && args.levels.length ? (
            <div className="break-words tool-preview-secondary">Levels: {args.levels.join(', ')}</div>
          ) : null}
          {typeof args.limit === 'number' ? (
            <div className="tool-preview-secondary">Limit: {args.limit}</div>
          ) : null}
          {steps ? <div>{steps.length} sequence steps</div> : null}
          {showResponse ? (
            <div className={failed ? 'tool-preview-text-danger' : 'tool-preview-text'}>
              <div className="font-medium">
                {failed
                  ? 'Browser action failed'
                  : output?.success === true
                    ? 'Completed'
                    : 'Browser response'}
              </div>
              {summary ? (
                <div
                  className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words"
                  data-browser-result-summary
                >
                  {summary.slice(0, 4000)}
                </div>
              ) : (
                <div>No additional details returned.</div>
              )}
            </div>
          ) : !action && !url && !target ? (
            <div>Inspecting the browser</div>
          ) : null}
        </div>
      </ScreenshotPreview>
    );
  }
);
BrowserActionPreview.displayName = 'BrowserActionPreview';
