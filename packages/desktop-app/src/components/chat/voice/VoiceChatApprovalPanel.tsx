import { memo } from 'react';

type VoiceChatApprovalPanelProps = {
  approving: boolean;
  rejecting: boolean;
  primaryLabel: string;
  secondaryLabel: string;
  onAutopilot?: () => void;
  onApprove: () => void;
  onReject: () => void;
  onViewDetails?: () => void;
};

export const VoiceChatApprovalPanel = memo(function VoiceChatApprovalPanel({
  approving,
  rejecting,
  primaryLabel,
  secondaryLabel,
  onAutopilot,
  onApprove,
  onReject,
  onViewDetails,
}: VoiceChatApprovalPanelProps) {
  return (
    <div className="mx-2 mb-2 flex justify-end pointer-events-auto">
      <div className="flex flex-col gap-1.5 w-28">
        {onAutopilot && (
          <button
            type="button"
            onClick={onAutopilot}
            disabled={approving || rejecting}
            className="relative w-full rounded-lg p-[2px] hover:scale-[1.02] active:scale-[0.98] transition-transform disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
            style={{ background: 'linear-gradient(135deg, #3b82f6, #1e40af)' }}
          >
            <div className="bg-slate-900/90 backdrop-blur-sm rounded-md px-4 py-1.5 text-center text-xs font-semibold text-white/95">
              Autopilot
            </div>
          </button>
        )}
        <button
          type="button"
          onClick={onApprove}
          disabled={approving || rejecting}
          className="relative w-full rounded-lg p-[2px] hover:scale-[1.02] active:scale-[0.98] transition-transform disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
          style={{ background: 'linear-gradient(135deg, #3b82f6, #1e40af)' }}
        >
          <div className="bg-slate-900/90 backdrop-blur-sm rounded-md px-4 py-1.5 text-center text-xs font-semibold text-white/95">
            {approving ? '...' : primaryLabel}
          </div>
        </button>
        <button
          type="button"
          onClick={onReject}
          disabled={approving || rejecting}
          className="relative w-full rounded-lg p-[2px] hover:scale-[1.02] active:scale-[0.98] transition-transform disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
          style={{ background: 'linear-gradient(135deg, #3b82f6, #1e40af)' }}
        >
          <div className="bg-slate-900/90 backdrop-blur-sm rounded-md px-4 py-1.5 text-center text-xs font-semibold text-white/95">
            {rejecting ? '...' : secondaryLabel}
          </div>
        </button>
        <button
          type="button"
          onClick={onViewDetails}
          disabled={!onViewDetails}
          className="relative w-full rounded-lg p-[2px] hover:scale-[1.02] active:scale-[0.98] transition-transform disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
          style={{ background: 'linear-gradient(135deg, #3b82f6, #1e40af)' }}
        >
          <div className="bg-slate-900/90 backdrop-blur-sm rounded-md px-4 py-1.5 text-center text-xs font-semibold text-white/95">
            Details
          </div>
        </button>
      </div>
    </div>
  );
});
