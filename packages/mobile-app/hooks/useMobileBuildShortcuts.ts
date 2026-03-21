import { useMemo } from 'react';

import { Bot, CalendarClock, Container, Globe, Wrench } from 'lucide-react-native';

export function useMobileBuildShortcuts(props: any) {
  const {
    t,
    logAppEvent,
    queueActiveChat,
    createRootAgentChatTarget,
    rootAgentContextIds,
    primaryBuildShortcutKeys,
  } = props;

  const buildShortcuts = useMemo(
    () => [
      {
        key: 'build-agents',
        title: t('builder.agents.title'),
        description: t('builder.agents.description'),
        icon: Bot,
        onPress: () => {
          logAppEvent('builder_shortcut_tapped', { shortcut: 'build_agents' });
          queueActiveChat(
            createRootAgentChatTarget(rootAgentContextIds.agentBuilder, 'Agent Builder')
          );
        },
      },
      {
        key: 'build-tools',
        title: t('builder.tools.title'),
        description: t('builder.tools.description'),
        icon: Wrench,
        onPress: () => {
          logAppEvent('builder_shortcut_tapped', { shortcut: 'build_tools' });
          logAppEvent('tool_create_started', { source: 'shortcut' });
          queueActiveChat(
            createRootAgentChatTarget(rootAgentContextIds.toolBuilder, 'Tool Builder')
          );
        },
      },
      {
        key: 'build-tasks',
        title: t('builder.tasks.title'),
        description: t('builder.tasks.description'),
        icon: CalendarClock,
        onPress: () => {
          logAppEvent('builder_shortcut_tapped', { shortcut: 'build_tasks' });
          queueActiveChat(
            createRootAgentChatTarget(rootAgentContextIds.taskBuilder, 'Task Builder')
          );
        },
      },
      {
        key: 'build-browsers',
        title: t('builder.browsers.title'),
        description: t('builder.browsers.description'),
        icon: Globe,
        onPress: () => {
          logAppEvent('builder_shortcut_tapped', { shortcut: 'build_browsers' });
          queueActiveChat(
            createRootAgentChatTarget(rootAgentContextIds.browserProfile, 'Browser Profile Builder')
          );
        },
      },
      {
        key: 'build-containers',
        title: t('builder.containers.title'),
        description: t('builder.containers.description'),
        icon: Container,
        onPress: () => {
          logAppEvent('builder_shortcut_tapped', { shortcut: 'build_containers' });
          queueActiveChat(
            createRootAgentChatTarget(
              rootAgentContextIds.terminalProfile,
              'Terminal Profile Builder'
            )
          );
        },
      },
    ],
    [createRootAgentChatTarget, logAppEvent, queueActiveChat, rootAgentContextIds, t]
  );

  const homeBuildShortcuts = useMemo(() => {
    const shortcutsByKey = new Map(buildShortcuts.map((item: any) => [item.key, item]));
    return primaryBuildShortcutKeys.map((key: string) => shortcutsByKey.get(key)).filter(Boolean);
  }, [buildShortcuts, primaryBuildShortcutKeys]);

  return {
    buildShortcuts,
    homeBuildShortcuts,
  };
}
