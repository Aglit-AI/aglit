import { useTypedTranslation } from '@/i18n';

import {
  type KeyboardEvent,
  type MouseEvent,
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
} from 'react';

import type { AgentExamplePhrase } from '@aglit-ai/types';
import { BrainCircuit, MessageSquare, MoreHorizontal, Shield, Sparkles } from 'lucide-react';

import type { ChatUIMode } from '../../components/chat/dialog/types';
import type { Agent } from '../../stores/agentStore';
import { AnchoredLauncherMenu, LauncherMenuItem } from '../AnchoredLauncherMenu';
import { VoiceBarsIcon } from '../icons/VoiceBarsIcon';
import {
  type HomeAgentSettingsDialogKey,
  HomeAgentSettingsDialogs,
} from './HomeAgentSettingsDialogs';

type LaunchOptions = {
  examplePhraseTagFilter?: string | string[] | null;
};

interface HomeAgentCardProps {
  agent: Agent;
  developerModeEnabled: boolean;
  onLaunchAgent: (
    agentId: string,
    examplePhrase?: AgentExamplePhrase | string,
    options?: LaunchOptions,
    mode?: ChatUIMode
  ) => void;
  onNavigateToAgent: (agentId: string) => void;
  examplePhraseTagFilter?: string | string[] | null;
  defaultDescription: string;
}

export const HomeAgentCard = memo(function HomeAgentCard({
  agent,
  developerModeEnabled,
  onLaunchAgent,
  onNavigateToAgent,
  examplePhraseTagFilter,
  defaultDescription,
}: HomeAgentCardProps) {
  const { t } = useTypedTranslation();
  const gearButtonRef = useRef<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeDialog, setActiveDialog] = useState<HomeAgentSettingsDialogKey>(null);

  const trimmedDescription = agent.shortDescription?.trim() || agent.description?.trim();
  const displayDescription = trimmedDescription
    ? `${trimmedDescription.slice(0, 160)}${trimmedDescription.length > 160 ? '...' : ''}`
    : defaultDescription;

  const launchOptions = useMemo<LaunchOptions | undefined>(() => {
    if (typeof examplePhraseTagFilter === 'undefined') {
      return undefined;
    }
    return { examplePhraseTagFilter };
  }, [examplePhraseTagFilter]);

  const openDialog = useCallback((dialogKey: Exclude<HomeAgentSettingsDialogKey, null>) => {
    setMenuOpen(false);
    setActiveDialog(dialogKey);
  }, []);

  const handleCardClick = useCallback(() => {
    if (!developerModeEnabled) {
      return;
    }
    onNavigateToAgent(agent.id);
  }, [agent.id, developerModeEnabled, onNavigateToAgent]);

  const handleCardKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      if (!developerModeEnabled) {
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        onNavigateToAgent(agent.id);
      }
    },
    [agent.id, developerModeEnabled, onNavigateToAgent]
  );

  const stopCardNavigation = useCallback((event: MouseEvent<HTMLElement>) => {
    event.stopPropagation();
  }, []);

  return (
    <>
      <article
        role={developerModeEnabled ? 'button' : undefined}
        tabIndex={developerModeEnabled ? 0 : -1}
        onClick={handleCardClick}
        onKeyDown={handleCardKeyDown}
        className={`group relative flex h-full flex-col justify-between rounded-xl border border-sky-400/25 bg-slate-950/70 p-3.5 transition hover:border-sky-400/45 hover:bg-slate-950/85 sm:rounded-2xl sm:p-4 ${
          developerModeEnabled
            ? 'cursor-pointer focus:outline-none focus:ring-2 focus:ring-sky-400/50'
            : ''
        }`}
      >
        <div className="space-y-2.5">
          <div
            className="flex items-start gap-2"
            onClick={stopCardNavigation}
            onMouseDown={stopCardNavigation}
          >
            <h3 className="flex-1 text-[15px] font-semibold text-left text-slate-50 line-clamp-2 sm:text-base">
              {agent.name}
            </h3>
            <button
              ref={gearButtonRef}
              type="button"
              aria-label={`Open ${agent.name} menu`}
              onClick={event => {
                event.stopPropagation();
                setMenuOpen(open => !open);
              }}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-transparent bg-transparent p-0 text-slate-400 transition hover:border-slate-700/70 hover:text-slate-100"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
          </div>
          <p className="text-xs text-slate-300 line-clamp-3 sm:text-sm">{displayDescription}</p>
        </div>
        <div
          className="mt-4 grid grid-cols-2 gap-1.5 sm:mt-5 sm:gap-2"
          onClick={stopCardNavigation}
        >
          <button
            type="button"
            onClick={() => onLaunchAgent(agent.id, undefined, launchOptions, 'text')}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-blue-400/40 bg-gradient-to-r from-sky-500 via-blue-500 to-indigo-500 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-[0_10px_25px_-12px_rgba(37,99,235,0.7)] transition hover:border-blue-300/60 hover:shadow-[0_14px_28px_-14px_rgba(37,99,235,0.8)] sm:rounded-xl sm:px-3 sm:py-2 sm:text-xs"
          >
            <MessageSquare size={13} />
            {t('toolRequest.chat')}
          </button>
          <button
            type="button"
            onClick={() => onLaunchAgent(agent.id, undefined, launchOptions, 'voice')}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-600/60 bg-slate-900/80 px-2.5 py-1.5 text-[11px] font-semibold text-slate-100 shadow-[0_8px_18px_-10px_rgba(15,23,42,0.8)] transition hover:border-slate-500/70 hover:bg-slate-900 sm:rounded-xl sm:px-3 sm:py-2 sm:text-xs"
          >
            <VoiceBarsIcon className="h-3 w-3 sm:h-3.5 sm:w-3.5" />
            {t('webApp.appPortal.speak')}
          </button>
        </div>
      </article>

      <AnchoredLauncherMenu
        isOpen={menuOpen}
        onClose={() => setMenuOpen(false)}
        anchorRef={gearButtonRef}
        side="bottom"
        align="end"
        widthClassName="w-[280px]"
      >
        <div className="pb-1">
          <div className="px-1">
            <LauncherMenuItem
              icon={<Sparkles className="h-[11px] w-[11px]" />}
              label="Details"
              subtitle="Name, description, instructions, start directory"
              onClick={() => openDialog('details')}
            />
            <LauncherMenuItem
              icon={<Shield className="h-[11px] w-[11px]" />}
              label="Permissions"
              subtitle="Terminal, file, browser, apps"
              onClick={() => openDialog('security')}
            />
            <LauncherMenuItem
              icon={<BrainCircuit className="h-[11px] w-[11px]" />}
              label="Intelligence"
              subtitle="Memories and instructions"
              onClick={() => openDialog('intelligence')}
            />
          </div>
        </div>
      </AnchoredLauncherMenu>

      <HomeAgentSettingsDialogs
        agent={agent}
        activeDialog={activeDialog}
        onClose={() => setActiveDialog(null)}
      />
    </>
  );
});
