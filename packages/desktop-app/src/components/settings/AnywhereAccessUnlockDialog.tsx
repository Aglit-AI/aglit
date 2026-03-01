import { memo, useEffect, useMemo, useState } from 'react';

import { CheckCircle2, Clock3, ExternalLink, Share2, Sparkles } from 'lucide-react';

import { typedApi } from '../../api/desktop-api';
import { Dialog } from '../Dialog';
import { UpgradePlanDialog } from '../UpgradePlanDialog';

type SharePlatform = 'facebook' | 'messages' | 'tiktok' | 'instagram' | 'share_link';
type UserTier = 'free' | 'pro' | 'business' | 'enterprise';

interface AnywhereAccessUnlockDialogProps {
  isOpen: boolean;
  onClose: () => void;
  requireTwoFactor: boolean;
  currentPlan?: 'Free' | 'Pro' | 'Business' | 'Enterprise';
  currentTier: UserTier;
  onEnabled: (nextRequireTwoFactor: boolean) => void;
}

const SHARE_LABELS: Record<SharePlatform, string> = {
  facebook: 'Facebook',
  messages: 'Messages',
  tiktok: 'TikTok',
  instagram: 'Instagram',
  share_link: 'Share Link',
};

const SHARE_ORDER: SharePlatform[] = ['facebook', 'messages', 'tiktok', 'instagram'];
const MIN_SHARE_WAIT_MS = 7_000;

const buildShareUrl = (platform: SharePlatform, shareText: string, shareLink: string): string => {
  const encodedText = encodeURIComponent(`${shareText} ${shareLink}`.trim());
  const encodedLink = encodeURIComponent(shareLink);

  switch (platform) {
    case 'facebook':
      return `https://www.facebook.com/sharer/sharer.php?u=${encodedLink}&quote=${encodeURIComponent(shareText)}`;
    case 'messages':
      return `sms:&body=${encodedText}`;
    case 'tiktok':
      return 'https://www.tiktok.com/upload?lang=en';
    case 'instagram':
      return 'https://www.instagram.com/';
    case 'share_link':
      return shareLink;
    default:
      return shareLink;
  }
};

const isUnlockAlreadyClaimedError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return message.includes('ANYWHERE_ACCESS_SHARE_UNLOCK_ALREADY_CLAIMED');
};

export const AnywhereAccessUnlockDialog = memo(function AnywhereAccessUnlockDialog({
  isOpen,
  onClose,
  requireTwoFactor,
  currentPlan,
  currentTier,
  onEnabled,
}: AnywhereAccessUnlockDialogProps) {
  const [selectedPlatform, setSelectedPlatform] = useState<SharePlatform | null>(null);
  const [shareIntentOpenedAt, setShareIntentOpenedAt] = useState<number | null>(null);
  const [shareIntentPlatform, setShareIntentPlatform] = useState<SharePlatform | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [isClaiming, setIsClaiming] = useState(false);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const shareLink = 'https://aglit.ai';
  const shareText = 'I use Aglit AI to run agents from desktop, web, and mobile.';

  const selectedPlatformLabel = useMemo(() => {
    if (!selectedPlatform) return null;
    return SHARE_LABELS[selectedPlatform];
  }, [selectedPlatform]);

  const resetState = () => {
    setSelectedPlatform(null);
    setShareIntentOpenedAt(null);
    setShareIntentPlatform(null);
    setIsClaiming(false);
    setInfoMessage(null);
    setErrorMessage(null);
  };

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const interval = window.setInterval(() => {
      setNowMs(Date.now());
    }, 500);
    return () => {
      window.clearInterval(interval);
    };
  }, [isOpen]);

  const handleClose = () => {
    resetState();
    onClose();
  };

  const handleShareClick = async (platform: SharePlatform) => {
    setSelectedPlatform(platform);
    setInfoMessage(null);
    setErrorMessage(null);

    const shareUrl = buildShareUrl(platform, shareText, shareLink);
    const openedAt = Date.now();
    try {
      await typedApi.post('/system/open-external', { url: shareUrl });
      setShareIntentOpenedAt(openedAt);
      setShareIntentPlatform(platform);
      setInfoMessage(
        platform === 'tiktok' || platform === 'instagram'
          ? `Post your share on ${SHARE_LABELS[platform]}, then come back and claim your 1-month unlock.`
          : `Complete your ${SHARE_LABELS[platform]} share, then come back and claim your 1-month unlock.`
      );
    } catch (_error) {
      window.open(shareUrl, '_blank', 'noopener,noreferrer');
      setShareIntentOpenedAt(openedAt);
      setShareIntentPlatform(platform);
    }
  };

  const handleCopyShareLink = async () => {
    const openedAt = Date.now();
    const shareCopyPayload = `${shareText} ${shareLink}`.trim();
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(shareCopyPayload);
      setSelectedPlatform('share_link');
      setShareIntentOpenedAt(openedAt);
      setShareIntentPlatform('share_link');
      setInfoMessage('Shareable link copied. Share it anywhere, then claim your 1-month unlock.');
      setErrorMessage(null);
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? `${error.message}. You can still share manually: ${shareLink}`
          : `Could not copy link. You can still share manually: ${shareLink}`
      );
    }
  };

  const shareIntentWaitMs =
    shareIntentOpenedAt && shareIntentPlatform === selectedPlatform
      ? Math.max(0, nowMs - shareIntentOpenedAt)
      : 0;
  const shareWaitRemainingMs = Math.max(0, MIN_SHARE_WAIT_MS - shareIntentWaitMs);
  const canClaimByBestEffort =
    Boolean(selectedPlatform) &&
    shareIntentOpenedAt !== null &&
    shareIntentPlatform === selectedPlatform &&
    shareIntentWaitMs >= MIN_SHARE_WAIT_MS;

  const handleClaimUnlock = async () => {
    if (!selectedPlatform || isClaiming) {
      return;
    }

    setIsClaiming(true);
    setErrorMessage(null);
    setInfoMessage(null);
    try {
      const response = await typedApi.call<{
        success: boolean;
        enableAnywhereAccess?: boolean;
        requireTwoFactor?: boolean;
      }>({
        method: 'POST',
        path: '/system/settings/anywhere-access/share-unlock',
        body: {
          platform: selectedPlatform,
          enableAnywhereAccess: true,
          requireTwoFactor,
          shareIntentOpenedAt,
          shareIntentWaitMs,
        },
      });

      if (response?.success && response.enableAnywhereAccess) {
        onEnabled(
          typeof response.requireTwoFactor === 'boolean'
            ? response.requireTwoFactor
            : requireTwoFactor
        );
        handleClose();
        return;
      }

      setErrorMessage('Unable to activate Anywhere Access. Please try again.');
    } catch (error) {
      if (isUnlockAlreadyClaimedError(error)) {
        setErrorMessage(
          'This account has already used the one-time social unlock. Upgrade to keep Anywhere Access enabled.'
        );
      } else {
        setErrorMessage(error instanceof Error ? error.message : 'Failed to claim unlock.');
      }
    } finally {
      setIsClaiming(false);
    }
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={handleClose}
      maxWidth="lg"
      title="Unlock Anywhere Access"
      description="Use a paid plan or share Aglit AI to get a one-time 30-day Anywhere Access unlock."
      showHeaderIcon={false}
    >
      <div className="space-y-4">
        <div className="rounded-xl border border-slate-700/70 bg-slate-900/70 p-4">
          <p className="text-sm font-semibold text-slate-100">Option 1: Upgrade your plan</p>
          <p className="mt-1 text-xs text-slate-400">
            Paid plans include persistent Anywhere Access without a monthly re-share.
          </p>
          <div className="mt-3">
            <UpgradePlanDialog currentTier={currentTier} currentPlan={currentPlan} size="sm">
              Upgrade plan
            </UpgradePlanDialog>
          </div>
        </div>

        <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-4">
          <div className="flex items-center gap-2 text-sky-100">
            <Sparkles size={16} />
            <p className="text-sm font-semibold">Option 2: Share and unlock for 30 days</p>
          </div>
          <p className="mt-1 text-xs text-sky-100/80">
            Share Aglit AI on one supported platform, then claim your one-time unlock.
          </p>

          <div className="mt-3 grid grid-cols-2 gap-2">
            {SHARE_ORDER.map(platform => {
              const active = selectedPlatform === platform;
              return (
                <button
                  key={platform}
                  type="button"
                  onClick={() => void handleShareClick(platform)}
                  className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs transition-colors ${
                    active
                      ? 'border-cyan-300/70 bg-cyan-500/20 text-cyan-100'
                      : 'border-slate-600/50 bg-slate-800/70 text-slate-200 hover:border-slate-500'
                  }`}
                >
                  <span>{SHARE_LABELS[platform]}</span>
                  <ExternalLink size={12} />
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => void handleCopyShareLink()}
            className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-slate-600/60 bg-slate-800/70 px-3 py-2 text-xs font-semibold text-slate-100 transition-colors hover:border-slate-500 hover:bg-slate-700/70"
          >
            <Share2 size={13} />
            Copy shareable link
          </button>

          <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-slate-300">
            <div className="inline-flex items-center gap-1 rounded-full border border-slate-600/60 px-2 py-1">
              <Clock3 size={12} />
              <span>One-time unlock</span>
            </div>
            <div className="inline-flex items-center gap-1 rounded-full border border-slate-600/60 px-2 py-1">
              <Share2 size={12} />
              <span>Platform required</span>
            </div>
          </div>

          {infoMessage ? (
            <p className="mt-3 rounded-lg border border-slate-700/70 bg-slate-900/70 px-3 py-2 text-xs text-slate-300">
              {infoMessage}
            </p>
          ) : null}
          {errorMessage ? (
            <p className="mt-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
              {errorMessage}
            </p>
          ) : null}
          {!canClaimByBestEffort && selectedPlatform ? (
            <p className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
              Best-effort check: wait {Math.ceil(shareWaitRemainingMs / 1000)}s after opening the
              share flow before claiming.
            </p>
          ) : null}

          <button
            type="button"
            onClick={() => void handleClaimUnlock()}
            disabled={!canClaimByBestEffort || isClaiming}
            className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-cyan-400/60 bg-cyan-500/20 px-3 py-2 text-sm font-semibold text-cyan-100 transition-colors hover:bg-cyan-500/30 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <CheckCircle2 size={15} />
            {isClaiming
              ? 'Activating unlock...'
              : !selectedPlatformLabel
                ? 'Select a platform to continue'
                : !canClaimByBestEffort
                  ? `Confirming share intent (${Math.ceil(shareWaitRemainingMs / 1000)}s)`
                  : selectedPlatformLabel
                    ? `I shared on ${selectedPlatformLabel} - Activate Anywhere Access`
                    : 'Select a platform to continue'}
          </button>
        </div>
      </div>
    </Dialog>
  );
});
