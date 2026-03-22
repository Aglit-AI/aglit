import { useCallback, useEffect, useMemo } from 'react';
import * as Linking from 'expo-linking';

import type { AgentSummary } from '../types/mobileApp';
import { useMobileAccountSettingsDrawerStore } from '../stores/mobile-account-settings-drawer-store';

type AnalyticsValue = string | number | boolean | null | undefined;

type UseMobileAccountLinksProps = {
  agents: AgentSummary[];
  rootAgentId: string;
  rootAgentName: string;
  logAppEvent: (eventName: string, params?: Record<string, AnalyticsValue>) => void;
  setInfoModal: (value: { title: string; url: string } | null) => void;
  chatHostUrl: string;
  userEmail: string | null;
};

export function useMobileAccountLinks(props: UseMobileAccountLinksProps) {
  const { agents, rootAgentId, rootAgentName, logAppEvent, setInfoModal, chatHostUrl, userEmail } =
    props;
  const setAccountSettingsDrawerState = useMobileAccountSettingsDrawerStore(
    state => state.setDrawerState
  );

  const shortcutAgents = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ id: string; name: string }> = [];
    list.push({ id: rootAgentId, name: rootAgentName });
    seen.add(rootAgentId);
    agents.forEach(agent => {
      if (seen.has(agent.id)) {
        return;
      }
      list.push({ id: agent.id, name: agent.name || agent.id });
      seen.add(agent.id);
    });
    return list;
  }, [agents, rootAgentId, rootAgentName]);

  const openShortcutUrl = useCallback(
    (url: string) => {
      const shortcutType = url.includes('://voice')
        ? 'voice'
        : url.includes('://chat')
          ? 'text'
          : 'unknown';
      logAppEvent('shortcut_url_opened', { shortcut_type: shortcutType });
      void Linking.openURL(url).catch(error => {
        console.warn('[Shortcuts] Failed to open URL:', url, error);
        logAppEvent('shortcut_url_failed', {
          shortcut_type: shortcutType,
          reason: error instanceof Error ? error.name : 'unknown',
        });
      });
    },
    [logAppEvent]
  );

  const handlePrivacyPress = useCallback(() => {
    logAppEvent('policy_opened', { policy_type: 'privacy' });
    setInfoModal({
      title: 'Privacy Policy',
      url: `${chatHostUrl}/privacy?client=mobile`,
    });
  }, [chatHostUrl, logAppEvent, setInfoModal]);

  const handleTermsPress = useCallback(() => {
    logAppEvent('policy_opened', { policy_type: 'terms' });
    setInfoModal({
      title: 'Terms of Service',
      url: `${chatHostUrl}/terms?client=mobile`,
    });
  }, [chatHostUrl, logAppEvent, setInfoModal]);

  const handleSocialLinkPress = useCallback(
    (key: string, url: string) => {
      logAppEvent('social_link_opened', { link_key: key, surface: 'account_drawer' });
      void Linking.openURL(url).catch(error => {
        console.warn('[social] Failed to open URL:', url, error);
        logAppEvent('social_link_failed', {
          link_key: key,
          surface: 'account_drawer',
          reason: error instanceof Error ? error.name : 'unknown',
        });
      });
    },
    [logAppEvent]
  );

  useEffect(() => {
    setAccountSettingsDrawerState({
      userEmail,
      handleSocialLinkPress,
      shortcutAgents,
      openShortcutUrl,
    });
  }, [
    handleSocialLinkPress,
    openShortcutUrl,
    setAccountSettingsDrawerState,
    shortcutAgents,
    userEmail,
  ]);

  return {
    handlePrivacyPress,
    handleTermsPress,
  };
}
