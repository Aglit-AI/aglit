import { memo } from 'react';
import { ScanEye, ShieldCheck, ShieldX } from 'lucide-react';

import { ExpandableSecureImage } from '../../shared/ExpandableSecureMedia';
import { extractTypedOutput, extractToolFramePath } from '../tools/shared';

/** Share safe request context and the exact inspected image across approval surfaces. */
export const SystemPromptPreview = memo(function SystemPromptPreview({
  args, result, metadata, showResponse,
}: {
  args: Record<string, unknown>;
  result: unknown;
  metadata?: Record<string, unknown>;
  showResponse: boolean;
}) {
  const output = showResponse ? extractTypedOutput<{ screenshotPath?: string; status?: string }>(result, metadata) : null;
  const frame = output?.screenshotPath || extractToolFramePath(metadata);
  const image = frame ? (
    <ExpandableSecureImage src={frame} alt="Inspected system prompt" dialogTitle="Inspected system prompt"
      className="h-36 w-full rounded tool-preview-raised object-contain" />
  ) : null;
  if (showResponse) return image;

  const inspecting = args.action === 'inspect_system_prompt';
  const denying = args.response === 'deny';
  const Icon = inspecting ? ScanEye : denying ? ShieldX : ShieldCheck;
  const title = inspecting ? 'Inspect system prompt' : denying ? 'Deny system prompt' : 'Allow once';
  const app = args.app_id === 'com.apple.Passwords' ? 'Passwords'
    : args.app_id === 'com.apple.SecurityAgent' ? 'macOS Security' : null;
  const description = inspecting
    ? `Read the current permission or unlock dialog${app ? ` in ${app}` : ''}.`
    : denying
      ? 'Dismiss the previously inspected permission or unlock dialog.'
      : 'Allow the previously inspected permission or unlock dialog once.';

  // Never enumerate arguments: challenge and credential references are private routing data.
  return (
    <div className="min-w-0 space-y-2" data-system-prompt-request>
      {image}
      <div className="overflow-hidden rounded-lg border tool-preview-border tool-preview-surface tool-preview-text">
        <div className="flex items-center gap-2 border-b tool-preview-border px-2.5 py-1.5">
          <Icon size={12} className="shrink-0 tool-preview-secondary" aria-hidden="true" />
          <span className="text-[11px] font-medium leading-4">{title}</span>
          {app ? <span className="ml-auto text-[10px] tool-preview-secondary">{app}</span> : null}
        </div>
        <div className="space-y-2 px-2.5 py-2 text-[10px] leading-[14px]">
          <p>{description}</p>
          {!inspecting && !denying ? (
            <p className="tool-preview-secondary">Any required credential is entered through protected input.</p>
          ) : null}
        </div>
      </div>
    </div>
  );
});
