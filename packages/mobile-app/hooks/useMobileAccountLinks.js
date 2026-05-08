import { useCallback, useEffect, useMemo } from 'react';

import * as Linking from 'expo-linking';

import { useMobileAccountSettingsDrawerStore } from '../stores/mobile-account-settings-drawer-store';

export function useMobileAccountLinks(props) {
  const { agents, rootAgentId, rootAgentName, logAppEvent, setInfoModal, appHostUrl, userEmail } =
    props;
  const setAccountSettingsDrawerState = useMobileAccountSettingsDrawerStore(
    state => state.setDrawerState
  );
  const shortcutAgents = useMemo(() => {
    const seen = new Set();
    const list = [];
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
    url => {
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
      url: `${appHostUrl}/privacy?client=mobile`,
    });
  }, [appHostUrl, logAppEvent, setInfoModal]);
  const handleTermsPress = useCallback(() => {
    logAppEvent('policy_opened', { policy_type: 'terms' });
    setInfoModal({
      title: 'Terms of Service',
      url: `${appHostUrl}/terms?client=mobile`,
    });
  }, [appHostUrl, logAppEvent, setInfoModal]);
  const handleSocialLinkPress = useCallback(
    (key, url) => {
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
