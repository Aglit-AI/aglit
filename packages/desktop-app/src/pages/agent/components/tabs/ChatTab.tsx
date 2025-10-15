import { useCallback, useEffect, useMemo, useState } from 'react';

import { AgentConfig } from '@aglit-ai/types';
import {
  AlertTriangle,
  ExternalLink,
  EyeOff,
  Key,
  Loader2,
  Monitor,
  Share2,
  Sparkles,
  TerminalSquare
} from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import { GradientButton } from '../../../../components/GradientButton';
import SessionDialog from '../../../../components/session-viewer/session-dialog/SessionDialog';
import { PublishModal } from '../shared/PublishModal';
import { UpgradePlanDialog } from '../../../../components/UpgradePlanDialog';
import api from '../../../../hooks/api';
import { type RemoteAccessResult, useDomainSetup } from '../../../../hooks/useDomainSetup';
import { useUserContext } from '../../../../hooks/useUser';
import { useAgentStatusStore } from '../../../../stores/agentStatusStore';
import { useAgentStore } from '../../../../stores/agentStore';
import { copyToClipboard } from '../../../../utils/urlUtils';

interface ChatTabProps {
  item: AgentConfig;
}

interface GeneratedApiKey {
  id: string;
  name: string;
  key: string;
  createdAt: string;
  lastUsed?: string;
}

const THEME_CSS_CHARACTER_LIMIT = 20000;

interface ChatConfigApiResponse {
  success: boolean;
  config?: {
    preferences?: {
      showBrowserStream?: boolean;
      showDesktopStream?: boolean;
      showTerminalStream?: boolean;
      hideToolUse?: boolean;
    };
    requireApiKey?: boolean;
    customThemeCss?: string | null;
  };
}

function ToggleButton({
  value,
  onChange,
  disabled,
  ariaLabel,
}: {
  value: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={value}
      aria-label={ariaLabel}
      onClick={() => {
        if (!disabled) {
          onChange(!value);
        }
      }}
      disabled={disabled}
      className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition-colors duration-200 ${
        value ? 'bg-blue-500' : 'bg-slate-500'
      } ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
    >
      <span
        className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform duration-200 ${
          value ? 'translate-x-5' : 'translate-x-1'
        }`}
      />
    </button>
  );
}

type PublishPreference = 'showBrowserStream' | 'showTerminalStream' | 'showToolActivity' | 'requireApiKey';

interface PublishConfiguratorDialogProps {
  isPublished: boolean;
  domainStatus: 'idle' | 'running' | 'success' | 'error';
  statusMessage?: string;
  progress?: number;
  subscriptionTier?: string | null;
  publicChatUrl: string;
  onCopyUrl: () => void;
  onOpenUrl: () => void;
  copiedUrl: boolean;
  generatingApiKey: boolean;
  generatedApiKey: GeneratedApiKey | null;
  copiedGeneratedKey: boolean;
  generateError: string | null;
  onGenerateApiKey: () => void;
  onCopyGeneratedKey: () => void;
  chatPreferences: {
    showBrowserStream: boolean;
    showTerminalStream: boolean;
    showToolActivity: boolean;
  };
  requireApiKey: boolean;
  onTogglePreference: (preference: PublishPreference, value: boolean) => void;
  isPreferenceDisabled: (preference: PublishPreference) => boolean;
  publishError?: string | null;
}

function PublishConfiguratorDialog({
  isPublished,
  domainStatus,
  statusMessage,
  progress,
  subscriptionTier,
  publicChatUrl,
  onCopyUrl,
  onOpenUrl,
  copiedUrl,
  generatingApiKey,
  generatedApiKey,
  copiedGeneratedKey,
  generateError,
  onGenerateApiKey,
  onCopyGeneratedKey,
  chatPreferences,
  requireApiKey,
  onTogglePreference,
  isPreferenceDisabled,
  publishError,
}: PublishConfiguratorDialogProps) {
  const preferenceBlocks = useMemo(
    () => [
      {
        key: 'showBrowserStream' as const,
        title: 'Show Browser Stream',
        description: 'Share the agent’s live browsing session with visitors.',
        icon: <Monitor className="h-4 w-4" />,
      },
      {
        key: 'showTerminalStream' as const,
        title: 'Show Terminal Stream',
        description: 'Expose command output as it happens.',
        icon: <TerminalSquare className="h-4 w-4" />,
      },
      {
        key: 'showToolActivity' as const,
        title: 'Show Tool Activity',
        description: 'Include tool executions within the timeline.',
        icon: <EyeOff className="h-4 w-4" />,
      },
    ],
    []
  );

  return (
    <div className="space-y-6 text-slate-200">
      <section className="rounded-2xl border border-slate-700/50 p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex flex-1 items-start gap-3">
            <span
              className={`mt-1 inline-flex h-3 w-3 rounded-full ${
                domainStatus === 'running'
                  ? 'animate-pulse bg-amber-400'
                  : isPublished
                    ? 'bg-emerald-500'
                    : 'bg-amber-500'
              }`}
            />
            <div>
              <p className="text-sm font-semibold text-white">
                {isPublished ? 'Public chat is live' : 'Public chat is not published'}
              </p>
              <p className="mt-1 text-xs text-slate-300/85">
                {isPublished
                  ? 'Visitors can open the public chat right now.'
                  : 'Publishing provisions a secure tunnel and reuses your configured tools.'}
              </p>
            </div>
          </div>
          <div className="text-xs text-slate-300/80">
            {subscriptionTier === 'free'
              ? 'Free tier URLs may rotate when the app restarts. Upgrade for a fixed domain.'
              : 'Your current plan keeps this shareable URL stable across restarts.'}
          </div>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-700/50 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-300">Public chat URL</p>
            <p className="mt-1 truncate font-mono text-sm text-white">
              {isPublished && publicChatUrl ? publicChatUrl : 'Publish to generate a shareable URL'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCopyUrl}
              disabled={!isPublished || !publicChatUrl}
              className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Share2 className="h-3 w-3" />
              {copiedUrl ? 'Copied!' : 'Copy'}
            </button>
            <button
              type="button"
              onClick={onOpenUrl}
              disabled={!isPublished || !publicChatUrl}
              className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <ExternalLink className="h-3 w-3" />
              Open
            </button>
          </div>
        </div>
        <p className="mt-3 text-xs text-slate-400">
          Publishing reuses your agent’s existing tools and guardrails. Use the options below to fine-tune the public
          experience before going live.
        </p>
      </section>

      <section className="rounded-2xl border border-slate-700/50 p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-semibold text-white">Generate an API key</p>
            <p className="mt-1 text-xs text-slate-300/80">
              Need a key on hand? Create one instantly and copy it to your clipboard.
            </p>
          </div>
          <button
            type="button"
            onClick={onGenerateApiKey}
            disabled={generatingApiKey}
            className="inline-flex items-center gap-2 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {generatingApiKey ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Generating…</span>
              </>
            ) : (
              <>
                <Key className="h-3.5 w-3.5" />
                <span>Generate</span>
              </>
            )}
          </button>
        </div>
        {generateError ? <p className="text-xs text-rose-300/90">{generateError}</p> : null}
        {generatedApiKey ? (
          <div className="mt-3 space-y-2 rounded-xl border border-slate-700/50 bg-slate-950/75 p-4 font-mono text-xs text-slate-100">
            <div className="flex items-center justify-between gap-3">
              <span className="truncate">{generatedApiKey.key}</span>
              <button
                type="button"
                onClick={onCopyGeneratedKey}
                className="whitespace-nowrap rounded-md border border-slate-600/60 px-2 py-1 font-sans text-[11px] font-medium uppercase tracking-wide text-slate-200 transition hover:bg-slate-800/70"
              >
                {copiedGeneratedKey ? 'Copied!' : 'Copy'}
              </button>
            </div>
            <p className="text-[11px] text-slate-400">
              This key is named <span className="font-semibold">{generatedApiKey.name}</span>. Keep it safe—we only show it once.
            </p>
          </div>
        ) : (
          <p className="mt-3 text-[11px] text-slate-400">
            Keys are timestamped automatically. You can rotate or delete them from the API keys tab later.
          </p>
        )}
      </section>

      <section className="grid gap-3 md:grid-cols-2">
        {preferenceBlocks.map(block => (
          <div
            key={block.key}
            className="flex items-start justify-between gap-4 rounded-xl border border-slate-700/50 px-4 py-3"
          >
            <div className="flex items-start gap-3">
              <div className="mt-1 flex h-8 w-8 items-center justify-center rounded-lg border border-slate-600/40 text-slate-200">
                {block.icon}
              </div>
              <div>
                <p className="text-sm font-semibold text-white">{block.title}</p>
                <p className="mt-1 text-xs text-slate-300/80">{block.description}</p>
              </div>
            </div>
            <ToggleButton
              value={chatPreferences[block.key]}
              onChange={value => onTogglePreference(block.key, value)}
              disabled={!isPublished || isPreferenceDisabled(block.key)}
              ariaLabel={`Toggle ${block.title}`}
            />
          </div>
        ))}
        <div className="flex items-start justify-between gap-4 rounded-xl border border-slate-700/50 px-4 py-3 md:col-span-2">
          <div className="flex items-start gap-3">
            <div className="mt-1 flex h-8 w-8 items-center justify-center rounded-lg border border-slate-600/40 text-slate-200">
              <Key className="h-4 w-4" />
            </div>
            <div>
              <p className="text-sm font-semibold text-white">Require API key</p>
              <p className="mt-1 text-xs text-slate-300/80">
                Enforce authentication before anyone can access this chat experience.
              </p>
            </div>
          </div>
          <ToggleButton
            value={requireApiKey}
            onChange={value => onTogglePreference('requireApiKey', value)}
            disabled={!isPublished || isPreferenceDisabled('requireApiKey')}
            ariaLabel="Toggle API key requirement"
          />
        </div>
      </section>

      {chatConfigError ? <p className="text-xs text-amber-300/90">{chatConfigError}</p> : null}
      {domainStatus === 'running' ? (
        <div className="rounded-xl border border-slate-700/50 px-4 py-3 text-xs text-slate-200">
          <div>{statusMessage || 'Setting up secure public access…'}</div>
          {progress !== undefined ? (
            <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-800/60">
              <div className="h-full rounded-full bg-cyan-400 transition-all duration-300" style={{ width: `${progress}%` }} />
            </div>
          ) : null}
        </div>
      ) : null}
      {publishError ? (
        <div className="rounded-xl border border-rose-600/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          Failed to publish: {publishError}
        </div>
      ) : null}
    </div>
  );
}
type PublishPreference = 'showBrowserStream' | 'showTerminalStream' | 'showToolActivity' | 'requireApiKey';

interface PublishConfiguratorBaseProps {
  isPublished: boolean;
  domainStatus: 'idle' | 'running' | 'success' | 'error';
  statusMessage?: string;
  progress?: number;
  publicChatUrl: string;
  onCopyUrl: () => void;
  onOpenUrl: () => void;
  copiedUrl: boolean;
  onPublish: () => void;
  onUnpublish: () => void;
  publishDisabled: boolean;
  unpublishDisabled: boolean;
  subscriptionTier?: string | null;
  chatPreferences: {
    showBrowserStream: boolean;
    showTerminalStream: boolean;
    showToolActivity: boolean;
  };
  requireApiKey: boolean;
  onTogglePreference: (preference: PublishPreference, value: boolean) => void;
  isPreferenceDisabled: (preference: PublishPreference) => boolean;
  chatConfigError: string | null;
  generatingApiKey: boolean;
  generatedApiKey: GeneratedApiKey | null;
  copiedGeneratedKey: boolean;
  generateError: string | null;
  onGenerateApiKey: () => void;
  onCopyGeneratedKey: () => void;
  publishError?: string | null;
}

function PublishConfiguratorPage(props: PublishConfiguratorBaseProps) {
  const {
    isPublished,
    domainStatus,
    statusMessage,
    progress,
    publicChatUrl,
    onCopyUrl,
    onOpenUrl,
    copiedUrl,
    onPublish,
    onUnpublish,
    publishDisabled,
    unpublishDisabled,
    subscriptionTier,
    chatPreferences,
    requireApiKey,
    onTogglePreference,
    isPreferenceDisabled,
    chatConfigError,
    generatingApiKey,
    generatedApiKey,
    copiedGeneratedKey,
    generateError,
    onGenerateApiKey,
    onCopyGeneratedKey,
    publishError,
  } = props;

  const preferenceBlocks = useMemo(
    () => [
      {
        key: 'showBrowserStream' as const,
        title: 'Show Browser Stream',
        description: 'Allow visitors to follow live browsing sessions.',
        icon: <Monitor className="h-4 w-4" />,
      },
      {
        key: 'showTerminalStream' as const,
        title: 'Show Terminal Stream',
        description: 'Share command output as it happens.',
        icon: <TerminalSquare className="h-4 w-4" />,
      },
      {
        key: 'showToolActivity' as const,
        title: 'Show Tool Activity',
        description: 'Display tool execution details within the timeline.',
        icon: <EyeOff className="h-4 w-4" />,
      },
    ],
    []
  );

  return (
    <DetailSectionCard
      title="Publish Controls"
      description="Manage public chat availability and adjust what visitors can see."
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm dark:border-slate-700 dark:bg-neutral-800">
          <div className="flex items-center gap-3">
            <span
              className={`inline-flex h-2.5 w-2.5 rounded-full ${domainStatus === 'running' ? 'animate-pulse' : ''} ${isPublished ? 'bg-emerald-500' : 'bg-amber-400'}`}
            />
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {isPublished ? 'Public chat is live' : 'Public chat is not published'}
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {isPublished
                  ? 'Visitors can open the public chat right now.'
                  : 'Publish to generate a shareable URL for your agent.'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {isPublished ? (
              <button
                type="button"
                onClick={onUnpublish}
                disabled={unpublishDisabled}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-500 dark:text-slate-200 dark:hover:bg-slate-800/60"
              >
                Unpublish
              </button>
            ) : null}
            <GradientButton variant="primary" onClick={onPublish} disabled={publishDisabled}>
              <Sparkles className="h-4 w-4" />
              <span>{domainStatus === 'running' ? 'Publishing…' : isPublished ? 'Manage publishing' : 'Publish'}</span>
            </GradientButton>
          </div>
        </div>

        <div className="space-y-5 rounded-lg border border-slate-200 bg-white px-4 py-4 shadow-sm dark:border-slate-700 dark:bg-neutral-800">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-300">
              <Share2 className="h-4 w-4" />
              <span>Public chat URL</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={onCopyUrl}
                disabled={!isPublished || !publicChatUrl}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800/60"
              >
                <Share2 className="h-3 w-3" />
                {copiedUrl ? 'Copied!' : 'Copy'}
              </button>
              <button
                onClick={onOpenUrl}
                disabled={!isPublished || !publicChatUrl}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800/60"
              >
                <ExternalLink className="h-3 w-3" />
                Open
              </button>
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 font-mono text-sm text-slate-800 dark:border-slate-700 dark:bg-neutral-900 dark:text-slate-100">
            {isPublished && publicChatUrl ? publicChatUrl : 'Publish to generate a shareable URL'}
          </div>
          <div className="space-y-4 lg:flex lg:gap-4 lg:space-y-0">
            <div className="flex-1 rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-neutral-800">
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">Share this link with anyone</p>
              <ul className="mt-3 space-y-2 text-xs text-slate-600 dark:text-slate-400">
                <li className="flex items-start gap-2">
                  <Sparkles className="mt-0.5 h-3.5 w-3.5 text-slate-500 dark:text-slate-300" />
                  <span>
                    {isPublished
                      ? 'Deliver a full-screen, mobile-friendly chat experience.'
                      : 'Once published, your chat opens in a full-screen, mobile-friendly interface.'}
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <Monitor className="mt-0.5 h-3.5 w-3.5 text-slate-500 dark:text-slate-300" />
                  <span>
                    {isPublished
                      ? 'The agent uses the same tools and configuration as your local setup.'
                      : 'Everyone will interact with the same tools and configuration as your local agent.'}
                  </span>
                </li>
                {subscriptionTier === 'free' ? (
                  <li className="flex flex-col gap-2 text-amber-600 dark:text-amber-400">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5" />
                      <span>Free tier: the URL may rotate when the app restarts.</span>
                    </div>
                    <UpgradePlanDialog
                      currentTier={subscriptionTier as any}
                      size="sm"
                      variant="primary-light"
                      className="text-xs font-medium text-amber-700 hover:text-amber-600 transition-colors dark:text-amber-300 dark:hover:text-amber-200"
                    >
                      Upgrade your plan for a permanent public URL
                    </UpgradePlanDialog>
                  </li>
                ) : null}
              </ul>
            </div>
            <div className="flex-1 rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-neutral-800">
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">Access & safety reminders</p>
              <div className="mt-3 space-y-2 text-xs text-slate-600 dark:text-slate-400">
                <div className="flex items-start gap-2">
                  <Key className="mt-0.5 h-3.5 w-3.5 text-blue-600 dark:text-blue-300" />
                  <span>Toggle API key protection whenever you need to manage access.</span>
                </div>
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 text-slate-500 dark:text-slate-300" />
                  <span>
                    {isPublished
                      ? 'Unpublish instantly if you want to pause access while keeping your configuration.'
                      : 'Publishing sets up secure tunneling automatically; you can unpublish at any time.'}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-3">
          {preferenceBlocks.map(block => (
            <div
              key={block.key}
              className="flex items-start justify-between gap-4 rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm dark:border-slate-700 dark:bg-neutral-800"
            >
              <div className="flex items-start gap-3">
                <div className="mt-1 flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-600 dark:bg-slate-700/80 dark:text-slate-100">
                  {block.icon}
                </div>
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">{block.title}</p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{block.description}</p>
                </div>
              </div>
              <ToggleButton
                value={chatPreferences[block.key]}
                onChange={value => onTogglePreference(block.key, value)}
                disabled={!isPublished || isPreferenceDisabled(block.key)}
                ariaLabel={`Toggle ${block.title}`}
              />
            </div>
          ))}
          <div className="flex items-start justify-between gap-4 rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm dark:border-slate-700 dark:bg-neutral-800">
            <div className="flex items-start gap-3">
              <div className="mt-1 flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-600 dark:bg-slate-700/80 dark:text-slate-100">
                <Key className="h-4 w-4" />
              </div>
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">Require API Key</p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Enforce authentication before anyone can access this chat.</p>
              </div>
            </div>
            <ToggleButton
              value={requireApiKey}
              onChange={value => onTogglePreference('requireApiKey', value)}
              disabled={!isPublished || isPreferenceDisabled('requireApiKey')}
              ariaLabel="Toggle API key requirement"
            />
          </div>
        </div>

        {!isPublished ? (
          <p className="text-xs text-slate-600 dark:text-slate-400">Publish your chat to enable these viewer controls.</p>
        ) : null}
        {chatConfigError ? (
          <p className="text-xs text-amber-600 dark:text-amber-400">{chatConfigError}</p>
        ) : null}

        {domainStatus === 'running' ? (
          <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs text-slate-700 dark:border-slate-700 dark:bg-neutral-800 dark:text-slate-300">
            <div>{statusMessage || 'Setting up secure public access...'}</div>
            {progress !== undefined ? (
              <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                <div
                  className="h-full rounded-full bg-slate-600 transition-all duration-300 dark:bg-slate-400"
                  style={{ width: `${progress}%` }}
                />
              </div>
            ) : null}
          </div>
        ) : null}

        {publishError ? (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
            Failed to publish: {publishError}
          </div>
        ) : null}
      </div>
    </DetailSectionCard>
  );
}

function PublishConfiguratorDialog(props: PublishConfiguratorBaseProps) {
  const {
    isPublished,
    domainStatus,
    statusMessage,
    progress,
    publicChatUrl,
    onCopyUrl,
    onOpenUrl,
    copiedUrl,
    onPublish,
    onUnpublish,
    publishDisabled,
    unpublishDisabled,
    subscriptionTier,
    chatPreferences,
    requireApiKey,
    onTogglePreference,
    isPreferenceDisabled,
    chatConfigError,
    generatingApiKey,
    generatedApiKey,
    copiedGeneratedKey,
    generateError,
    onGenerateApiKey,
    onCopyGeneratedKey,
    publishError,
  } = props;

  const preferenceBlocks = useMemo(
    () => [
      {
        key: 'showBrowserStream' as const,
        title: 'Show Browser Stream',
        description: 'Share live browsing activity with visitors.',
        icon: <Monitor className="h-4 w-4" />,
      },
      {
        key: 'showTerminalStream' as const,
        title: 'Show Terminal Stream',
        description: 'Expose terminal output in real time.',
        icon: <TerminalSquare className="h-4 w-4" />,
      },
      {
        key: 'showToolActivity' as const,
        title: 'Show Tool Activity',
        description: 'Include tool executions within the timeline.',
        icon: <EyeOff className="h-4 w-4" />,
      },
    ],
    []
  );

  return (
    <div className="space-y-6 text-slate-200">
      <section className="rounded-2xl border border-slate-700/50 p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex flex-1 items-start gap-3">
            <span
              className={`mt-1 inline-flex h-3 w-3 rounded-full ${
                domainStatus === 'running'
                  ? 'animate-pulse bg-amber-400'
                  : isPublished
                    ? 'bg-emerald-500'
                    : 'bg-amber-500'
              }`}
            />
            <div>
              <p className="text-sm font-semibold text-white">
                {isPublished ? 'Public chat is live' : 'Public chat is not published'}
              </p>
              <p className="mt-1 text-xs text-slate-300/80">
                {isPublished
                  ? 'Visitors can open the public chat right now.'
                  : 'Publishing provisions a secure tunnel and reuses your configured tools.'}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isPublished ? (
              <button
                type="button"
                onClick={onUnpublish}
                disabled={unpublishDisabled}
                className="rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
              >
                Unpublish
              </button>
            ) : null}
            <GradientButton onClick={onPublish} disabled={publishDisabled} variant="primary" className="px-4 py-2">
              <Sparkles className="h-4 w-4" />
              <span>{domainStatus === 'running' ? 'Publishing…' : isPublished ? 'Manage publishing' : 'Publish'}</span>
            </GradientButton>
          </div>
        </div>
        {subscriptionTier === 'free' ? (
          <div className="mt-4 rounded-xl border border-amber-400/30 p-4 text-xs text-amber-200">
            <div className="mb-2 flex items-center gap-2 font-semibold uppercase tracking-wide text-amber-100">
              <AlertTriangle className="h-3.5 w-3.5" />
              Free tier limitation
            </div>
            <p className="text-amber-100/90">
              Free plans use rotating URLs. Upgrade for a fixed domain and faster provisioning.
            </p>
            <div className="mt-2">
              <UpgradePlanDialog currentTier={subscriptionTier as any} size="sm" variant="primary">
                Upgrade plan
              </UpgradePlanDialog>
            </div>
          </div>
        ) : null}
      </section>

      <section className="rounded-2xl border border-slate-700/50 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-300">Public chat URL</p>
            <p className="mt-1 truncate font-mono text-sm text-white">
              {isPublished && publicChatUrl ? publicChatUrl : 'Publish to generate a shareable URL'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCopyUrl}
              disabled={!isPublished || !publicChatUrl}
              className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Share2 className="h-3 w-3" />
              {copiedUrl ? 'Copied!' : 'Copy'}
            </button>
            <button
              type="button"
              onClick={onOpenUrl}
              disabled={!isPublished || !publicChatUrl}
              className="inline-flex items-center gap-1 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <ExternalLink className="h-3 w-3" />
              Open
type PublishPreference = 'showBrowserStream' | 'showTerminalStream' | 'showToolActivity' | 'requireApiKey';

  const [remoteAccessResult, setRemoteAccessResult] = useState<RemoteAccessResult | null>(null);
  const [pollingTempUrl, setPollingTempUrl] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const defaultChatPreferences = useMemo(
    () => ({
      showBrowserStream: true,
      showTerminalStream: true,
      showToolActivity: true,
    }),
    []
  );
  const [chatPreferences, setChatPreferences] = useState(() => ({
    showBrowserStream: defaultChatPreferences.showBrowserStream,
    showTerminalStream: defaultChatPreferences.showTerminalStream,
    showToolActivity: defaultChatPreferences.showToolActivity,
  }));
  const [requireApiKey, setRequireApiKey] = useState(true);
  const [isLoadingChatConfig, setIsLoadingChatConfig] = useState(false);
  const [chatConfigError, setChatConfigError] = useState<string | null>(null);
  const [updatingPreference, setUpdatingPreference] = useState<Record<string, boolean>>({});
  const [isPublishDialogOpen, setIsPublishDialogOpen] = useState(false);
  const [confirmingPublish, setConfirmingPublish] = useState(false);
  const [generatedApiKey, setGeneratedApiKey] = useState<GeneratedApiKey | null>(null);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [generatingApiKey, setGeneratingApiKey] = useState(false);
  const [copiedGeneratedKey, setCopiedGeneratedKey] = useState(false);

  const [customThemeCss, setCustomThemeCss] = useState<string | null>(null);
  const [themeCssDraft, setThemeCssDraft] = useState('');
  const [isSavingThemeCss, setIsSavingThemeCss] = useState(false);
  const [themeCssFeedback, setThemeCssFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [isChatBuilderOpen, setIsChatBuilderOpen] = useState(false);
  const [chatBuilderPrompt, setChatBuilderPrompt] = useState<string | null>(null);
  const [configRefreshIndex, setConfigRefreshIndex] = useState(0);

  // Get user subscription info
  const {
    subscription,
    isLoading: isLoadingSubscription,
    syncSubscriptionStatus,
  } = useUserContext();

  // Get agent status from store
  const agentStatus = useAgentStatusStore(state =>
    agent?.id ? state.getAgentStatus(agent.id) : null
  );
  const { isOnline, remoteChatEnabled, remoteAccessDomain, tunnelUrl } = agentStatus || {
    isOnline: false,
    remoteChatEnabled: false,
    remoteAccessDomain: null,
    tunnelUrl: null,
  };

  const { setAgentRemoteAccess, refreshAgents } = useAgentStore();
  const {
    setupRemoteAccess,
    unpublishRemoteAccess,
    reset: resetDomainSetup,
    status: domainStatus,
    progress,
    statusMessage,
    error,
  } = useDomainSetup(agent?.id);

  // Derive the public chat URL
  const publicChatUrl =
    subscription.tier !== 'free' && remoteAccessDomain
      ? `https://${remoteAccessDomain}/chat`
      : tunnelUrl
        ? `https://${tunnelUrl}/chat`
        : remoteAccessDomain
          ? `https://${remoteAccessDomain}/chat`
          : '';

  // Poll for temporary URL (for free tier)
  const pollForTempUrl = useCallback(
    async (agentId: string) => {
      if (pollingTempUrl) return;

      setPollingTempUrl(true);
      console.log(`🔄 [ChatTab] Starting polling for temp URL for agent: ${agentId}`);

      const maxAttempts = 12;
      let attempts = 0;

      const poll = async (): Promise<void> => {
        if (attempts >= maxAttempts) {
          console.log(`⏰ [ChatTab] Polling timeout for agent: ${agentId}`);
          setPollingTempUrl(false);
          return;
        }

        attempts++;

        try {
          const response = await api.call<{
            success: boolean;
            tunnelUrl: string | null;
            isActive: boolean;
            tunnelStatus: string | null;
            message: string;
          }>({
            method: 'GET',
            path: `/remote-access/agent/${agentId}/temp-url`,
          });

          if (response.success && response.tunnelUrl) {
            console.log(`✅ [ChatTab] Got temp URL for ${agentId}: ${response.tunnelUrl}`);
            if (agentId) {
              useAgentStatusStore.getState().refreshAgent(agentId);
            }
            setPollingTempUrl(false);
            if (agent) {
              setAgentRemoteAccess(agent.id, true, undefined, undefined);
            }
            return;
          }

          console.log(
            `⏳ [ChatTab] Still waiting for temp URL... attempt ${attempts}/${maxAttempts}`
          );
          setTimeout(poll, 5000);
        } catch (error) {
          console.error(`❌ [ChatTab] Error polling for temp URL:`, error);
          setTimeout(poll, 5000);
        }
      };

      poll();
    },
    [pollingTempUrl, agent, setAgentRemoteAccess]
  );

  useEffect(() => {
    // Sync subscription status when component mounts
    syncSubscriptionStatus().catch(error => {
      console.warn('Failed to sync subscription on publishing tab:', error);
    });

    // Force refresh agent status to get latest published state
    if (agent?.id) {
      useAgentStatusStore.getState().refreshAgent(agent.id);
    }
  }, [agent?.id, syncSubscriptionStatus]);

  useEffect(() => {
    if (domainStatus === 'idle') return;

    if (domainStatus === 'success') {
      if (agent?.id) {
        useAgentStatusStore.getState().refreshAgent(agent.id);
      }
      const timer = setTimeout(() => {
        if (!subscription.tier || subscription.tier === 'free') {
          if (agent?.id) {
            useAgentStatusStore.getState().refreshAgent(agent.id);
          }
          pollForTempUrl(agent.id);
        } else {
          if (remoteAccessResult && agent) {
            setAgentRemoteAccess(
              agent.id,
              true,
              remoteAccessResult.domain,
              remoteAccessResult.publicKey
            );
          }
        }
      }, 1000);

      return () => {
        clearTimeout(timer);
      };
    }
  }, [
    domainStatus,
    remoteAccessResult,
    agent,
    setAgentRemoteAccess,
    subscription.tier,
    pollForTempUrl,
  ]);

  useEffect(() => {
    setCopiedUrl(false);
  }, [publicChatUrl]);

  useEffect(() => {
    if (!agent?.id) {
      return;
    }

    let isSubscribed = true;
    setIsLoadingChatConfig(true);
    setChatConfigError(null);

    api
      .call<ChatConfigApiResponse>({
        method: 'GET',
        path: `/remote-access/agent/${agent.id}/chat-config`,
      })
      .then(response => {
        if (!isSubscribed) return;

        if (response?.success && response.config) {
          const preferences = response.config.preferences;
          setChatPreferences({
            showBrowserStream:
              typeof preferences?.showBrowserStream === 'boolean'
                ? preferences.showBrowserStream
                : typeof preferences?.showDesktopStream === 'boolean'
                  ? preferences.showDesktopStream
                  : defaultChatPreferences.showBrowserStream,
            showTerminalStream:
              typeof preferences?.showTerminalStream === 'boolean'
                ? preferences.showTerminalStream
                : defaultChatPreferences.showTerminalStream,
            showToolActivity:
              typeof preferences?.hideToolUse === 'boolean'
                ? !preferences.hideToolUse
                : defaultChatPreferences.showToolActivity,
          });
          setRequireApiKey(response.config.requireApiKey !== false);
          const themeCss =
            typeof response.config.customThemeCss === 'string'
              ? response.config.customThemeCss
              : null;
          setCustomThemeCss(themeCss);
          setThemeCssDraft(themeCss ?? '');
          setThemeCssFeedback(null);
        } else {
          setChatPreferences({
            showBrowserStream: defaultChatPreferences.showBrowserStream,
            showTerminalStream: defaultChatPreferences.showTerminalStream,
            showToolActivity: defaultChatPreferences.showToolActivity,
          });
          setRequireApiKey(true);
          setCustomThemeCss(null);
          setThemeCssDraft('');
          setThemeCssFeedback(null);
        }
      })
      .catch(error => {
        if (!isSubscribed) return;
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes('404')) {
          setChatPreferences({
            showBrowserStream: defaultChatPreferences.showBrowserStream,
            showTerminalStream: defaultChatPreferences.showTerminalStream,
            showToolActivity: defaultChatPreferences.showToolActivity,
          });
          setRequireApiKey(true);
          setCustomThemeCss(null);
          setThemeCssDraft('');
          setThemeCssFeedback(null);
        } else {
          console.warn('⚠️ Failed to load chat stream preferences:', error);
          setChatConfigError('Unable to load stream preferences right now.');
        }
      })
      .finally(() => {
        if (isSubscribed) {
          setIsLoadingChatConfig(false);
        }
      });

    return () => {
      isSubscribed = false;
    };
  }, [agent?.id, defaultChatPreferences, configRefreshIndex]);

  const updateChatConfig = useCallback(
    async (changes: {
      showBrowserStream?: boolean;
      showTerminalStream?: boolean;
      showToolActivity?: boolean;
      requireApiKey?: boolean;
    }) => {
      if (!agent?.id) {
        return;
      }

      const updateKeys = Object.keys(changes) as Array<
        'showBrowserStream' | 'showTerminalStream' | 'showToolActivity' | 'requireApiKey'
      >;
      if (updateKeys.length === 0) {
        return;
      }

      const previousPreferences = { ...chatPreferences };
      const previousRequire = requireApiKey;

      setChatConfigError(null);
      setUpdatingPreference(prev => {
        const next = { ...prev };
        updateKeys.forEach(key => {
          next[key] = true;
        });
        return next;
      });

      if (Object.prototype.hasOwnProperty.call(changes, 'showBrowserStream')) {
        setChatPreferences(prev => ({
          ...prev,
          showBrowserStream:
            typeof changes.showBrowserStream === 'boolean'
              ? changes.showBrowserStream
              : prev.showBrowserStream,
        }));
      }
      if (Object.prototype.hasOwnProperty.call(changes, 'showTerminalStream')) {
        setChatPreferences(prev => ({
          ...prev,
          showTerminalStream:
            typeof changes.showTerminalStream === 'boolean'
              ? changes.showTerminalStream
              : prev.showTerminalStream,
        }));
      }
      if (Object.prototype.hasOwnProperty.call(changes, 'showToolActivity')) {
        setChatPreferences(prev => ({
          ...prev,
          showToolActivity:
            typeof changes.showToolActivity === 'boolean'
              ? changes.showToolActivity
              : prev.showToolActivity,
        }));
      }
      if (Object.prototype.hasOwnProperty.call(changes, 'requireApiKey')) {
        if (typeof changes.requireApiKey === 'boolean') {
          setRequireApiKey(changes.requireApiKey);
          if (!changes.requireApiKey) {
            setGeneratedApiKey(null);
            setGenerateError(null);
            setCopiedGeneratedKey(false);
          }
        }
      }

      try {
        const payload: Record<string, unknown> = {};
        if (typeof changes.showBrowserStream === 'boolean') {
          payload.showBrowserStream = changes.showBrowserStream;
        }
        if (typeof changes.showTerminalStream === 'boolean') {
          payload.showTerminalStream = changes.showTerminalStream;
        }
        if (typeof changes.showToolActivity === 'boolean') {
          payload.hideToolUse = !changes.showToolActivity;
        }
        if (typeof changes.requireApiKey === 'boolean') {
          payload.requireApiKey = changes.requireApiKey;
        }

        const response = await api.call<ChatConfigApiResponse>({
          method: 'PUT',
          path: `/remote-access/agent/${agent.id}/chat-config`,
          body: payload,
        });

        if (response?.success && response.config) {
          const preferences = response.config.preferences;
          setChatPreferences({
            showBrowserStream:
              typeof preferences?.showBrowserStream === 'boolean'
                ? preferences.showBrowserStream
                : defaultChatPreferences.showBrowserStream,
            showTerminalStream:
              typeof preferences?.showTerminalStream === 'boolean'
                ? preferences.showTerminalStream
                : defaultChatPreferences.showTerminalStream,
            showToolActivity:
              typeof preferences?.hideToolUse === 'boolean'
                ? !preferences.hideToolUse
                : defaultChatPreferences.showToolActivity,
          });
          setRequireApiKey(response.config.requireApiKey !== false);
          if (Object.prototype.hasOwnProperty.call(response.config, 'customThemeCss')) {
            setCustomThemeCss(
              typeof response.config.customThemeCss === 'string'
                ? response.config.customThemeCss
                : null
            );
          }
        } else {
          throw new Error('Failed to update chat configuration');
        }
      } catch (error) {
        console.error('Failed to update chat stream preferences:', error);
        setChatConfigError(
          error instanceof Error ? error.message : 'Failed to update stream preferences'
        );
        setChatPreferences(previousPreferences);
        setRequireApiKey(previousRequire);
      } finally {
        setUpdatingPreference(prev => {
          const next = { ...prev };
          updateKeys.forEach(key => {
            delete next[key];
          });
          return next;
        });
      }
    },
    [agent?.id, chatPreferences, requireApiKey, defaultChatPreferences]
  );

  const handlePublish = useCallback(() => {
    if (domainStatus === 'running' || confirmingPublish) {
      return;
    }
    setGeneratedApiKey(null);
    setGenerateError(null);
    setCopiedGeneratedKey(false);
    setCopiedUrl(false);
    setIsPublishDialogOpen(true);
  }, [confirmingPublish, domainStatus]);

  const handleConfirmPublish = useCallback(async () => {
    if (!agent?.id || domainStatus === 'running' || confirmingPublish) return;

    setConfirmingPublish(true);

    try {
      setGenerateError(null);
      setCopiedGeneratedKey(false);
      const result = await setupRemoteAccess('chat');
      if (result) {
        setRemoteAccessResult(result);
      }

      await refreshAgents();
      await useAgentStatusStore.getState().refreshAgent(agent.id);
    } catch (error) {
      console.error('Failed to publish chat:', error);
    } finally {
      setConfirmingPublish(false);
    }
  }, [agent?.id, domainStatus, confirmingPublish, setupRemoteAccess, refreshAgents]);

  const handleClosePublishDialog = useCallback(() => {
    if (confirmingPublish || domainStatus === 'running') {
      return;
    }
    setIsPublishDialogOpen(false);
    setGenerateError(null);
    setCopiedGeneratedKey(false);
    resetDomainSetup();
  }, [confirmingPublish, domainStatus, resetDomainSetup]);

  const handleGenerateApiKey = useCallback(async () => {
    if (!agent?.id) {
      return;
    }

    setGeneratingApiKey(true);
    setGenerateError(null);
    setCopiedGeneratedKey(false);

    try {
      const timestamp = new Date();
      const formatted = timestamp.toISOString().replace('T', ' ').replace(/\..+$/, '');
      const name = `Public Chat ${formatted}`;

      const response = await api.call<GeneratedApiKey>({
        method: 'POST',
        path: `/agents/${agent.id}/api-keys`,
        body: { name },
      });

      setGeneratedApiKey(response);

    } catch (error) {
      setGenerateError(error instanceof Error ? error.message : 'Failed to generate API key');
    } finally {
      setGeneratingApiKey(false);
    }
  }, [agent?.id]);

  const handleCopyGeneratedKey = useCallback(async () => {
    if (!generatedApiKey) {
      return;
    }
    try {
      await copyToClipboard(generatedApiKey.key);
      setCopiedGeneratedKey(true);
      setTimeout(() => setCopiedGeneratedKey(false), 2000);
    } catch (error) {
      setGenerateError(error instanceof Error ? error.message : 'Failed to copy API key');
    }
  }, [generatedApiKey]);

  const handleUnpublish = useCallback(async () => {
    if (!agent?.id) return;

    try {
      // Just disable chat - keep the domain if MCP is still enabled
      await api.call({
        method: 'PUT',
        path: `/agents/${agent.id}`,
        body: { remoteChatEnabled: false },
      });

      await refreshAgents();
      await useAgentStatusStore.getState().refreshAgent(agent.id);
    } catch (error) {
      console.error('Failed to unpublish chat:', error);
    }
  }, [agent?.id, refreshAgents]);

  const handleCopyUrl = useCallback(() => {
    if (publicChatUrl) {
      copyToClipboard(publicChatUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2000);
    }
  }, [publicChatUrl]);

  const handleOpenUrl = useCallback(() => {
    if (publicChatUrl) {
      window.open(publicChatUrl, '_blank');
    }
  }, [publicChatUrl]);

  const handlePreferenceToggle = useCallback(
    (
      preference: 'showBrowserStream' | 'showTerminalStream' | 'showToolActivity' | 'requireApiKey',
      value: boolean
    ) => {
      if (preference === 'showBrowserStream') {
        void updateChatConfig({ showBrowserStream: value });
      } else if (preference === 'showTerminalStream') {
        void updateChatConfig({ showTerminalStream: value });
      } else if (preference === 'showToolActivity') {
        void updateChatConfig({ showToolActivity: value });
      } else {
        void updateChatConfig({ requireApiKey: value });
      }
    },
    [updateChatConfig]
  );

  const isPreferenceDisabled = useCallback(
    (preference: 'showBrowserStream' | 'showTerminalStream' | 'showToolActivity' | 'requireApiKey') =>
      isLoadingChatConfig || Boolean(updatingPreference[preference]),
    [isLoadingChatConfig, updatingPreference]
  );

  const isThemeCssDirty = themeCssDraft !== (customThemeCss ?? '');
  const isThemeCssTooLarge = themeCssDraft.length > THEME_CSS_CHARACTER_LIMIT;
  const canSaveThemeCss = isThemeCssDirty && !isSavingThemeCss && !isThemeCssTooLarge;

  useEffect(() => {
    if (themeCssFeedback?.type !== 'success') {
      return;
    }
    const timeout = window.setTimeout(() => setThemeCssFeedback(null), 3000);
    return () => window.clearTimeout(timeout);
  }, [themeCssFeedback]);

  const handleThemeCssChange = useCallback((value: string) => {
    setThemeCssDraft(value);
    setThemeCssFeedback(null);
  }, []);

  const handleResetThemeCss = useCallback(() => {
    setThemeCssDraft(customThemeCss ?? '');
    setThemeCssFeedback(null);
  }, [customThemeCss]);

  const handleSaveThemeCss = useCallback(async () => {
    if (!agent?.id) {
      return;
    }

    if (themeCssDraft.length > THEME_CSS_CHARACTER_LIMIT) {
      setThemeCssFeedback({
        type: 'error',
        message: `Custom CSS must be under ${THEME_CSS_CHARACTER_LIMIT.toLocaleString()} characters.`,
      });
      return;
    }

    setIsSavingThemeCss(true);
    setThemeCssFeedback(null);

    try {
      const payloadCss = themeCssDraft.trim().length > 0 ? themeCssDraft : null;
        const response = await api.call<ChatConfigApiResponse>({
          method: 'PUT',
          path: `/remote-access/agent/${agent.id}/chat-config`,
          body: { customThemeCss: payloadCss },
        });

      if (response?.success && response.config) {
        const preferences = response.config.preferences;
        setChatPreferences({
          showBrowserStream:
            typeof preferences?.showBrowserStream === 'boolean'
              ? preferences.showBrowserStream
              : typeof preferences?.showDesktopStream === 'boolean'
                ? preferences.showDesktopStream
                : defaultChatPreferences.showBrowserStream,
          showTerminalStream:
            typeof preferences?.showTerminalStream === 'boolean'
              ? preferences.showTerminalStream
              : defaultChatPreferences.showTerminalStream,
          showToolActivity:
            typeof preferences?.hideToolUse === 'boolean'
              ? !preferences.hideToolUse
              : defaultChatPreferences.showToolActivity,
        });
        setRequireApiKey(response.config.requireApiKey !== false);
        const nextCss =
          typeof response.config.customThemeCss === 'string'
            ? response.config.customThemeCss
            : null;
        setCustomThemeCss(nextCss);
        setThemeCssDraft(nextCss ?? '');
        setThemeCssFeedback({ type: 'success', message: 'Custom theme updated.' });
        setConfigRefreshIndex(prev => prev + 1);
      } else {
        throw new Error('Failed to update chat configuration');
      }
    } catch (error) {
      console.error('❌ Failed to update custom chat theme:', error);
      setThemeCssFeedback({
        type: 'error',
        message:
          error instanceof Error ? error.message : 'Failed to update custom theme.',
      });
    } finally {
      setIsSavingThemeCss(false);
    }
  }, [agent?.id, themeCssDraft, defaultChatPreferences]);

  const handleOpenChatBuilder = useCallback(() => {
    if (!agent) {
      return;
    }
    const togglesSummary = [
      `- Browser stream: ${chatPreferences.showBrowserStream ? 'enabled' : 'hidden'}`,
      `- Terminal stream: ${chatPreferences.showTerminalStream ? 'enabled' : 'hidden'}`,
      `- Tool activity: ${chatPreferences.showToolActivity ? 'visible' : 'hidden'}`,
      `- API key required: ${requireApiKey ? 'yes' : 'no'}`,
    ].join('\n');
    const cssExcerpt =
      themeCssDraft.trim().length > 0
        ? `Current CSS:\n${themeCssDraft}`
        : 'There is no custom CSS applied yet.';
    const prompt = `We are configuring the public chat experience for the agent \"${agent.name}\" (id: ${agent.id}).\nCurrent remote chat settings:\n${togglesSummary}\n\n${cssExcerpt}\n\nPlease propose improvements to the chat presentation, and use the 1p_chat_builder_update_chat_config tool to apply any changes (including toggles and CSS). When updating CSS, keep it concise and comment important sections.`;
    setChatBuilderPrompt(prompt);
    setIsChatBuilderOpen(true);
  }, [agent, chatPreferences, requireApiKey, themeCssDraft]);

  const handleChatBuilderClose = useCallback(() => {
    setIsChatBuilderOpen(false);
    setChatBuilderPrompt(null);
    setConfigRefreshIndex(prev => prev + 1);
  }, []);

  const isPublished = remoteChatEnabled && Boolean(publicChatUrl);
  const preferenceBlocks: Array<{
    key: 'showBrowserStream' | 'showTerminalStream' | 'showToolActivity';
    title: string;
    description: string;
    icon: JSX.Element;
  }> = useMemo(
    () => [
      {
        key: 'showBrowserStream',
        title: 'Show Browser Stream',
        description: 'Allow visitors to follow live browsing sessions.',
        icon: <Monitor className="h-4 w-4" />,
      },
      {
        key: 'showTerminalStream',
        title: 'Show Terminal Stream',
        description: 'Share command output as it happens.',
        icon: <TerminalSquare className="h-4 w-4" />,
      },
      {
        key: 'showToolActivity',
        title: 'Show Tool Activity',
        description: 'Display tool execution details within the timeline.',
        icon: <EyeOff className="h-4 w-4" />,
      },
    ],
    []
  );
  const modalContent = (
    <div className="space-y-6 text-slate-200">
      <section className="rounded-2xl border border-slate-700/40 bg-slate-900/45 p-5 shadow-[0_16px_60px_rgba(15,23,42,0.45)]">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex flex-1 items-start gap-3">
            <span
              className={`mt-1 inline-flex h-3 w-3 rounded-full ${
                domainStatus === 'running'
                  ? 'animate-pulse bg-amber-400'
                  : isPublished
                    ? 'bg-emerald-500'
                    : 'bg-amber-500'
              }`}
            />
            <div>
              <p className="text-sm font-semibold text-white">
                {isPublished ? 'Public chat is live' : 'Public chat is not published'}
              </p>
              <p className="mt-1 text-xs text-slate-300/80">
                {isPublished
                  ? 'Visitors can open the public chat right now.'
                  : 'Publishing provisions secure tunneling, matches your local tools, and keeps you in control.'}
              </p>
            </div>
          </div>
          <ul className="grid flex-1 gap-3 sm:grid-cols-3">
            {[
              {
                label: 'Curated sharing',
                body: 'Decide which live streams are visible before launching.',
              },
              {
                label: 'API key optional',
                body: 'Gate access when you need it; rotate keys any time.',
              },
              {
                label: 'Instant rollback',
                body: 'Pause access without losing your configuration.',
              },
            ].map(item => (
              <li
                key={item.label}
                className="rounded-xl border border-slate-700/40 bg-slate-900/60 px-4 py-3 text-xs text-slate-300/90"
              >
                <p className="font-semibold uppercase tracking-wide text-slate-200/90">{item.label}</p>
                <p className="mt-1 leading-relaxed">{item.body}</p>
              </li>
            ))}
          </ul>
        </div>
        {subscription.tier === 'free' ? (
          <div className="mt-4 flex flex-col gap-2 rounded-xl border border-amber-400/30 bg-amber-500/10 p-4 text-xs text-amber-200">
            <div className="flex items-center gap-2 font-semibold uppercase tracking-wide text-amber-100">
              <AlertTriangle className="h-3.5 w-3.5" />
              Free tier limitation
            </div>
            <p>
              Free plans use rotating URLs. Upgrade for a fixed domain and faster provisioning.
            </p>
            <div>
              <UpgradePlanDialog currentTier={subscription.tier} size="sm" variant="primary">
                Upgrade plan
              </UpgradePlanDialog>
            </div>
          </div>
        ) : null}
      </section>

      <section className="rounded-2xl border border-slate-700/40 bg-slate-900/45 p-5">
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm font-semibold text-white">Generate an API key</p>
              <p className="mt-1 text-xs text-slate-300/80">
                Need a key on hand? Create one instantly and copy it to your clipboard.
              </p>
            </div>
            <button
              type="button"
              onClick={handleGenerateApiKey}
              disabled={generatingApiKey}
              className="inline-flex items-center gap-2 rounded-md border border-slate-600/60 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {generatingApiKey ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Generating…</span>
                </>
              ) : (
                <>
                  <Key className="h-3.5 w-3.5" />
                  <span>Generate</span>
                </>
              )}
            </button>
          </div>
          {generateError ? (
            <p className="text-xs text-rose-300/90">{generateError}</p>
          ) : null}
          {generatedApiKey ? (
            <div className="space-y-2 rounded-xl border border-slate-700/50 bg-slate-950/75 p-4 font-mono text-xs text-slate-100">
              <div className="flex items-center justify-between gap-3">
                <span className="truncate">{generatedApiKey.key}</span>
                <button
                  type="button"
                  onClick={handleCopyGeneratedKey}
                  className="whitespace-nowrap rounded-md border border-slate-600/60 px-2 py-1 font-sans text-[11px] font-medium uppercase tracking-wide text-slate-200 transition hover:bg-slate-800/70"
                >
                  {copiedGeneratedKey ? 'Copied!' : 'Copy'}
                </button>
              </div>
              <p className="text-[11px] text-slate-400">
                This key is named <span className="font-semibold">{generatedApiKey.name}</span>. Keep it safe—we only
                show it once.
              </p>
            </div>
          ) : (
            <p className="text-[11px] text-slate-400">
              Keys are timestamped automatically. You can rotate or delete them from the API keys tab later.
            </p>
          )}
        </div>
      </section>

      <section className="grid gap-3 md:grid-cols-2">
        {preferenceBlocks.map(block => (
          <div
            key={block.key}
            className="flex items-start justify-between gap-4 rounded-xl border border-slate-700/40 bg-slate-900/45 px-4 py-3"
          >
            <div className="flex items-start gap-3">
              <div className="mt-1 flex h-8 w-8 items-center justify-center rounded-lg border border-slate-600/40 bg-slate-900/80 text-slate-200">
                {block.icon}
              </div>
              <div>
                <p className="text-sm font-semibold text-white">{block.title}</p>
                <p className="mt-1 text-xs text-slate-300/80">{block.description}</p>
              </div>
            </div>
            <ToggleButton
              value={chatPreferences[block.key]}
              onChange={value => handlePreferenceToggle(block.key, value)}
              disabled={!isPublished || isPreferenceDisabled(block.key)}
              ariaLabel={`Toggle ${block.title}`}
            />
          </div>
        ))}
        <div className="flex items-start justify-between gap-4 rounded-xl border border-slate-700/40 bg-slate-900/45 px-4 py-3 md:col-span-2">
          <div className="flex items-start gap-3">
            <div className="mt-1 flex h-8 w-8 items-center justify-center rounded-lg border border-slate-600/40 bg-slate-900/80 text-slate-200">
              <Key className="h-4 w-4" />
            </div>
            <div>
              <p className="text-sm font-semibold text-white">Require API key</p>
              <p className="mt-1 text-xs text-slate-300/80">
                Enforce authentication before anyone can access the chat experience.
              </p>
            </div>
          </div>
          <ToggleButton
            value={requireApiKey}
            onChange={value => handlePreferenceToggle('requireApiKey', value)}
            disabled={!isPublished || isPreferenceDisabled('requireApiKey')}
            ariaLabel="Toggle API key requirement"
          />
        </div>
      </section>

      {chatConfigError ? (
        <p className="text-xs text-amber-300/90">{chatConfigError}</p>
      ) : null}

      {domainStatus === 'running' ? (
        <div className="rounded-xl border border-slate-700/40 bg-slate-900/50 px-4 py-3 text-xs text-slate-200">
          <div>{statusMessage || 'Setting up secure public access…'}</div>
          {progress !== undefined ? (
            <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-800/60">
              <div
                className="h-full rounded-full bg-cyan-400 transition-all duration-300"
                style={{ width: `${progress}%` }}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <div className="rounded-xl border border-rose-600/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          Failed to publish: {error}
        </div>
      ) : null}
    </div>
  );

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Remote Chat"
        description="Publish a secure, read-only chat experience for this agent."
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/70 bg-white/90 px-4 py-3 shadow-sm dark:border-slate-700/60 dark:bg-neutral-900/70">
            <div className="flex items-center gap-3">
              <span
                className={`inline-flex h-2.5 w-2.5 rounded-full ${
                  domainStatus === 'running' ? 'animate-pulse bg-amber-400' : isPublished ? 'bg-emerald-500' : 'bg-amber-400'
                }`}
              />
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  {isPublished ? 'Public chat is live' : 'Public chat is not published'}
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  {isPublished
                    ? 'Visitors can open the public chat right now.'
                    : 'Launch publishing to generate a secure shareable URL.'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {isPublished ? (
                <button
                  type="button"
                  onClick={handleUnpublish}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 transition hover:bg-slate-100 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800/70"
                >
                  Unpublish
                </button>
              ) : null}
              <GradientButton
                variant="primary"
                onClick={handlePublish}
                disabled={domainStatus === 'running'}
                className="px-4 py-2"
              >
                <Sparkles className="h-4 w-4" />
                <span>
                  {isPublished ? 'Manage publishing' : domainStatus === 'running' ? 'Publishing…' : 'Publish'}
                </span>
              </GradientButton>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200/60 bg-white/90 p-4 shadow-sm dark:border-slate-700/60 dark:bg-neutral-900/70">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                <Share2 className="h-3.5 w-3.5" />
                <span>Public chat URL</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={handleCopyUrl}
                  disabled={!isPublished || !publicChatUrl}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800/70"
                >
                  <Share2 className="h-3 w-3" />
                  {copiedUrl ? 'Copied!' : 'Copy'}
                </button>
                <button
                  onClick={handleOpenUrl}
                  disabled={!isPublished || !publicChatUrl}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800/70"
                >
                  <ExternalLink className="h-3 w-3" />
                  Open
                </button>
              </div>
            </div>
            <div className="mt-3 rounded-lg border border-dashed border-slate-300/80 bg-white/95 px-4 py-3 font-mono text-sm text-slate-800 dark:border-slate-600/60 dark:bg-neutral-950/60 dark:text-slate-100">
              {isPublished && publicChatUrl ? publicChatUrl : 'Publish to generate a shareable URL'}
            </div>
            <p className="mt-3 text-xs text-slate-600 dark:text-slate-400">
              Publishing reuses your existing tools and guardrails. Need to tweak the experience? Use the Publish
              button to adjust live streams, API key requirements, and more.
            </p>
          </div>

          {domainStatus === 'running' ? (
            <div className="rounded-xl border border-slate-200/70 bg-white/80 px-4 py-3 text-xs text-slate-700 shadow-sm dark:border-slate-700/60 dark:bg-neutral-900/70 dark:text-slate-300">
              <div>{statusMessage || 'Setting up secure public access…'}</div>
              {progress !== undefined ? (
                <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                  <div
                    className="h-full rounded-full bg-slate-600 transition-all duration-300 dark:bg-slate-400"
                    style={{ width: `${progress}%` }}
                  />
                </div>
              ) : null}
            </div>
          ) : null}

          {error ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
              Failed to publish: {error}
            </div>
          ) : null}
        </div>
      </DetailSectionCard>
      {/* <DetailSectionCard
        title="Custom Theme"
        description="Adjust optional CSS overrides for the public chat experience."
      >
        <div className="space-y-4">
          {themeCssFeedback ? (
            <p
              className={`text-xs font-medium ${
                themeCssFeedback.type === 'success'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-amber-600 dark:text-amber-400'
              }`}
            >
              {themeCssFeedback.message}
            </p>
          ) : null}
          <textarea
            value={themeCssDraft}
            onChange={event => handleThemeCssChange(event.target.value)}
            placeholder=".public-chat-container { background: #0b1120; }"
            rows={6}
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono text-slate-800 shadow-inner transition focus:border-slate-400 focus:outline-none dark:border-slate-700 dark:bg-slate-900/70 dark:text-slate-100 dark:focus:border-slate-500"
          />
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <span
              className={
                isThemeCssTooLarge
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-slate-500 dark:text-slate-400'
              }
            >
              {themeCssDraft.length.toLocaleString()} / {THEME_CSS_CHARACTER_LIMIT.toLocaleString()} characters
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleResetThemeCss}
                disabled={!isThemeCssDirty || isSavingThemeCss}
                className={`rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-800/60 ${
                  !isThemeCssDirty || isSavingThemeCss ? 'cursor-not-allowed opacity-60' : ''
                }`}
              >
                Reset
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleSaveThemeCss();
                }}
                disabled={!canSaveThemeCss}
                className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:bg-slate-500 dark:bg-slate-200 dark:text-slate-900 dark:hover:bg-slate-100"
              >
                {isSavingThemeCss ? 'Saving…' : 'Save CSS'}
              </button>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-3 py-3 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-900/40 dark:text-slate-400">
            <span>
              Need a hand designing the public chat? Launch the Chat Builder agent to iterate on these
              settings.
            </span>
            <button
              type="button"
              onClick={handleOpenChatBuilder}
              disabled={isChatBuilderOpen}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800/60"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Launch Builder Agent</span>
            </button>
          </div>
        </div>
      </DetailSectionCard> */}

      <PublishModal
        isOpen={isPublishDialogOpen}
        onClose={handleClosePublishDialog}
        onConfirm={handleConfirmPublish}
        confirming={confirmingPublish}
        status={domainStatus}
        statusMessage={statusMessage}
      progress={progress}
      errorMessage={error}
      agentName={agent?.name ?? null}
      isPublished={isPublished}
      publicChatUrl={publicChatUrl}
      onCopyUrl={handleCopyUrl}
      onOpenUrl={handleOpenUrl}
      copiedUrl={copiedUrl}
    >
      <PublishConfiguratorDialog
        isPublished={isPublished}
        domainStatus={domainStatus}
        statusMessage={statusMessage}
        progress={progress}
        subscriptionTier={subscription.tier}
        publicChatUrl={publicChatUrl}
        onCopyUrl={handleCopyUrl}
        onOpenUrl={handleOpenUrl}
        copiedUrl={copiedUrl}
        generatingApiKey={generatingApiKey}
        generatedApiKey={generatedApiKey}
        copiedGeneratedKey={copiedGeneratedKey}
        generateError={generateError}
        onGenerateApiKey={handleGenerateApiKey}
        onCopyGeneratedKey={handleCopyGeneratedKey}
        chatPreferences={chatPreferences}
        requireApiKey={requireApiKey}
        onTogglePreference={handlePreferenceToggle}
        isPreferenceDisabled={isPreferenceDisabled}
        publishError={error}
      />
    </PublishModal>

      {isChatBuilderOpen ? (
        <SessionDialog
          isOpen={isChatBuilderOpen}
          onClose={handleChatBuilderClose}
          agentId="chat-builder"
          provider="claude"
          initialMessage={chatBuilderPrompt || undefined}
          autoLaunch={false}
          shouldPrefillInitialMessage={false}
          inlineModeOverride
          streamPreferencesOverride={{
            browser: chatPreferences.showBrowserStream,
            terminal: chatPreferences.showTerminalStream,
          }}
          hideToolEvents={false}
          agentConfigOverride={agent}
        />
      ) : null}
    </div>
  );
}
