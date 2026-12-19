import { memo } from 'react';
import { ScanEye, ShieldCheck, ShieldX } from 'lucide-react';

import { ExpandableSecureImage } from '../../shared/ExpandableSecureMedia';
import { extractTypedOutput, extractToolFramePath } from '../tools/shared';

type PromptResult = {
  platform?: string;
  success?: boolean;
  status?: string;
  kind?: string;
  reason?: string;
  summary?: string;
  response?: string;
  screenshotPath?: string;
};

function windowsResultText(output: PromptResult): string {
  if (output.success === true) {
    if (output.status === 'no_prompt') return 'No Windows prompt was open at inspection.';
    if (output.status === 'responded') {
      if (output.response === 'allow_once') return 'Allowed once.';
      if (output.response === 'deny') return 'Denied.';
    }
    // Only show the inspected dialog's native text. Never display the
    // challenge, credential references or a previous desktop frame.
    if (output.status === 'pending' && output.kind === 'elevation' &&
        typeof output.summary === 'string' && output.summary.length > 0 && output.summary.length <= 2000) {
      return output.summary;
    }
  }
  switch (output.reason) {
    case 'secure_desktop_unavailable':
      return 'Windows switched to the secure desktop. Aglit could not read the prompt.';
    case 'credential_required':
      return 'Windows requires credentials on the device.';
    case 'native_helper_unavailable':
      return 'The Windows prompt helper is unavailable.';
    case 'prompt_changed':
    case 'invalid_challenge':
      return 'Inspect the current Windows prompt again before responding.';
    default:
      return 'Aglit could not verify the Windows prompt.';
  }
}

/** Show only evidence from the inspected prompt. */
export const SystemPromptPreview = memo(function SystemPromptPreview({
  args, result, metadata, showResponse,
}: {
  args: Record<string, unknown>;
  result: unknown;
  metadata?: Record<string, unknown>;
  showResponse: boolean;
}) {
  const output = showResponse ? extractTypedOutput<PromptResult>(result, metadata) : null;
  if (output?.platform === 'windows') {
    return (
      <div className="min-w-0 rounded-lg border tool-preview-border tool-preview-surface tool-preview-text">
        <div className="flex items-center gap-2 border-b tool-preview-border px-2.5 py-1.5">
          <ScanEye size={12} className="shrink-0 tool-preview-secondary" aria-hidden="true" />
          <span className="text-[11px] font-medium leading-4">Windows User Account Control</span>
        </div>
        <p dir="auto" className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words px-2.5 py-2 text-[10px] leading-[14px]">
          {windowsResultText(output)}
        </p>
      </div>
    );
  }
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
