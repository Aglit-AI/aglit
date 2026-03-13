import type { ComponentType, MutableRefObject } from 'react';
import type {
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollView as ScrollViewType,
} from 'react-native';
import { ActivityIndicator, ScrollView, Text, TouchableOpacity, View } from 'react-native';

import { LinearGradient } from 'expo-linear-gradient';
import {
  CalendarClock,
  ChevronRight,
  ClipboardCheck,
  MessageSquare,
  Sparkles,
  WifiOff,
} from 'lucide-react-native';

import type { TypedTFunction } from '../../i18n';
import {
  type MobileHomeWidgetItem,
  MobileHomeWidgetsSection,
} from '../home/MobileHomeWidgetsSection';

type AgentSummary = {
  id: string;
  name: string;
  shortDescription?: string | null;
  description?: string | null;
};

type HomeTask = {
  id: string;
  name?: string | null;
};

type BuildShortcut = {
  key: string;
  title: string;
  description: string;
  icon: ComponentType<{ size: number; color: string; strokeWidth: number }>;
  onPress: () => void;
};

type MobileHomePageProps = {
  styles: Record<string, any>;
  t: TypedTFunction;
  sectionMaxWidth: number;
  scopedHomeWidgets: MobileHomeWidgetItem[];
  homeWidgetsLoading: boolean;
  widgetCardWidth: number;
  onOpenHomeWidgetLink: (url: string) => void;
  homeTasks: HomeTask[];
  runningTaskId: string | null;
  isRestoringSession: boolean;
  tasksLoading: boolean;
  taskCardWidth: number;
  onRunTask: (task: HomeTask) => void;
  agentsSectionTitle: string;
  agentsLoading: boolean;
  agentsError: string | null;
  displayedAgents: AgentSummary[];
  agentPages: AgentSummary[][];
  agentsPagerRef: MutableRefObject<ScrollViewType | null>;
  agentPageWidth: number;
  agentCardWidth: number;
  onAgentsMomentumScrollEnd: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onOpenReconnect: () => void;
  onOpenAgentChat: (agent: AgentSummary, mode: 'chat' | 'speak') => void;
  VoiceIconComponent: ComponentType<{ size: number; color: string; strokeWidth: number }>;
  homeBuildShortcuts: BuildShortcut[];
  buildCardSize: number;
  hasPersistentComputerFooter: boolean;
  currentComputerName: string | null;
  canSwitchComputers: boolean;
  onSwitchComputers: () => void;
  connectionLostReason: string;
  deviceSetupRequiredReason: string;
  desktopUnreachableReason: string;
  chatsError: string | null;
};

export function MobileHomePage({
  styles,
  t,
  sectionMaxWidth,
  scopedHomeWidgets,
  homeWidgetsLoading,
  widgetCardWidth,
  onOpenHomeWidgetLink,
  homeTasks,
  runningTaskId,
  isRestoringSession,
  tasksLoading,
  taskCardWidth,
  onRunTask,
  agentsSectionTitle,
  agentsLoading,
  agentsError,
  displayedAgents,
  agentPages,
  agentsPagerRef,
  agentPageWidth,
  agentCardWidth,
  onAgentsMomentumScrollEnd,
  onOpenReconnect,
  onOpenAgentChat,
  VoiceIconComponent,
  homeBuildShortcuts,
  buildCardSize,
  hasPersistentComputerFooter,
  currentComputerName,
  canSwitchComputers,
  onSwitchComputers,
  connectionLostReason,
  deviceSetupRequiredReason,
  desktopUnreachableReason,
  chatsError,
}: MobileHomePageProps) {
  const statusReason = agentsError ?? chatsError;
  const showDesktopStatusBanner =
    statusReason === connectionLostReason ||
    statusReason === deviceSetupRequiredReason ||
    statusReason === desktopUnreachableReason;
  const statusTitle =
    statusReason === connectionLostReason
      ? t('mobile.twoFactor.connectionLost')
      : t('mobile.twoFactor.desktopUnreachable');
  const statusBody =
    statusReason === connectionLostReason
      ? t('mobile.connectionLostTapReconnect')
      : t('mobile.desktopUnavailableTapSetup');

  return (
    <>
      {showDesktopStatusBanner ? (
        <TouchableOpacity
          style={[styles.section, styles.mobileStatusBanner, { maxWidth: sectionMaxWidth }]}
          onPress={onOpenReconnect}
          activeOpacity={0.8}
        >
          <View style={styles.mobileStatusBannerIconWrap}>
            <WifiOff size={16} color="#fbbf24" strokeWidth={2.2} />
          </View>
          <View style={styles.mobileStatusBannerTextWrap}>
            <Text style={styles.mobileStatusBannerTitle}>{statusTitle}</Text>
            <Text style={styles.mobileStatusBannerBody}>{statusBody}</Text>
          </View>
          <ChevronRight size={16} color="#94a3b8" strokeWidth={2.2} />
        </TouchableOpacity>
      ) : null}

      <MobileHomeWidgetsSection
        widgets={scopedHomeWidgets}
        isLoading={homeWidgetsLoading}
        maxWidth={sectionMaxWidth}
        cardWidth={widgetCardWidth}
        onOpenLink={onOpenHomeWidgetLink}
      />

      {homeTasks.length > 0 ? (
        <View style={[styles.section, styles.homeTasksSection, { maxWidth: sectionMaxWidth }]}>
          <View style={styles.sectionHeader}>
            <CalendarClock size={16} color="#38bdf8" strokeWidth={2.2} />
            <View>
              <Text style={styles.sectionTitle}>{t('mobileApp.tasks.title')}</Text>
              <Text style={styles.sectionSubtitle}>{t('mobileApp.tasks.subtitle')}</Text>
            </View>
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.homeTasksScroller}
            style={styles.homeTasksScrollView}
            accessibilityRole="scrollbar"
            accessibilityLabel={t('mobileApp.tasks.accessibilityLabel')}
          >
            <View style={styles.homeTasksRow}>
              {homeTasks.map(task => {
                const taskName =
                  typeof task.name === 'string' && task.name.trim().length > 0
                    ? task.name
                    : t('mobileApp.tasks.untitledTask');
                const isRunning = runningTaskId === task.id;
                const disableLaunch = isRestoringSession || tasksLoading || Boolean(runningTaskId);
                return (
                  <View key={task.id} style={[styles.homeTaskCard, { width: taskCardWidth }]}>
                    <Text style={styles.homeTaskTitle} numberOfLines={1} ellipsizeMode="tail">
                      {taskName}
                    </Text>
                    <TouchableOpacity
                      style={[
                        styles.homeTaskRunButton,
                        disableLaunch && styles.homeTaskRunButtonDisabled,
                      ]}
                      disabled={disableLaunch}
                      onPress={() => onRunTask(task)}
                      activeOpacity={0.85}
                      accessibilityRole="button"
                      accessibilityLabel={t('mobileApp.tasks.launchTask', { name: taskName })}
                      accessibilityHint={t('mobileApp.tasks.runNowHint')}
                    >
                      {isRunning ? (
                        <ActivityIndicator size="small" color="#bae6fd" />
                      ) : (
                        <ClipboardCheck size={14} color="#bae6fd" strokeWidth={2.3} />
                      )}
                    </TouchableOpacity>
                  </View>
                );
              })}
            </View>
          </ScrollView>
        </View>
      ) : null}

      <View style={[styles.section, styles.homeAgentsSection, { maxWidth: sectionMaxWidth }]}>
        <View style={styles.sectionHeader}>
          <Sparkles size={18} color="#38bdf8" strokeWidth={2.2} />
          <View>
            <Text style={styles.sectionTitle}>{agentsSectionTitle}</Text>
            <Text style={styles.sectionSubtitle}>{t('home.agentsSection.subtitle')}</Text>
          </View>
        </View>

        {isRestoringSession ? (
          <View style={styles.agentsMessage}>
            <ActivityIndicator size="small" color="#38bdf8" />
            <Text style={styles.menuLoaderLabel}>{t('mobile.connectingToDesktop')}</Text>
          </View>
        ) : agentsLoading ? (
          <View style={styles.agentsMessage}>
            <ActivityIndicator size="small" color="#38bdf8" />
            <Text style={styles.menuLoaderLabel}>{t('mobile.loadingAgents')}</Text>
          </View>
        ) : agentsError ? (
          <TouchableOpacity style={styles.menuError} onPress={onOpenReconnect} activeOpacity={0.7}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <WifiOff size={16} color="#94a3b8" strokeWidth={2.2} />
              <Text style={[styles.menuErrorText, { color: '#94a3b8' }]}>
                {agentsError === connectionLostReason
                  ? t('mobile.connectionLostTapReconnect')
                  : agentsError === deviceSetupRequiredReason ||
                      agentsError === desktopUnreachableReason
                    ? t('mobile.desktopUnavailableTapSetup')
                    : agentsError}
              </Text>
            </View>
          </TouchableOpacity>
        ) : displayedAgents.length === 0 ? (
          <View style={styles.menuEmpty}>
            <Text style={styles.menuEmptyTitle}>{t('home.emptyAgents.title')}</Text>
            <Text style={styles.menuEmptyBody}>{t('home.emptyAgents.description')}</Text>
          </View>
        ) : (
          <View style={styles.agentsCarouselContainer} pointerEvents="box-none">
            <ScrollView
              ref={agentsPagerRef}
              horizontal
              pagingEnabled
              decelerationRate="fast"
              snapToInterval={agentPageWidth}
              snapToAlignment="start"
              showsHorizontalScrollIndicator={false}
              style={styles.agentsPager}
              contentContainerStyle={styles.agentsPagerContent}
              onMomentumScrollEnd={onAgentsMomentumScrollEnd}
              scrollEventThrottle={16}
              accessibilityRole="scrollbar"
              accessibilityLabel={t('mobileApp.accessibility.publishedAgentsCarousel')}
            >
              {agentPages.map((pageAgents, pageIndex) => (
                <View
                  key={`agent-page-${pageIndex}`}
                  style={[styles.agentsPage, { width: agentPageWidth }]}
                >
                  <View style={styles.agentWideCardWrapper}>
                    {pageAgents.map(agent => (
                      <View key={agent.id} style={[styles.agentCard, { width: agentCardWidth }]}>
                        <View style={[styles.menuItemContent, styles.agentCardContent]}>
                          <Text
                            style={styles.agentCardTitle}
                            numberOfLines={1}
                            ellipsizeMode="tail"
                          >
                            {agent.name}
                          </Text>
                          <Text style={styles.agentCardSubtitle} numberOfLines={3}>
                            {agent.shortDescription ||
                              agent.description ||
                              t('home.defaultAgentDescription')}
                          </Text>
                        </View>
                        <View style={styles.agentLaunchRow}>
                          <TouchableOpacity
                            style={[
                              styles.agentLaunchButton,
                              styles.agentLaunchMainButton,
                              isRestoringSession && styles.agentLaunchButtonDisabled,
                            ]}
                            onPress={() => onOpenAgentChat(agent, 'chat')}
                            disabled={isRestoringSession}
                            activeOpacity={0.9}
                            accessibilityLabel={t('mobileApp.agents.openChatFor', {
                              name: agent.name,
                            })}
                            accessibilityHint={t('mobileApp.agents.chatHint')}
                          >
                            <LinearGradient
                              colors={
                                isRestoringSession
                                  ? ['#1e3a8a', '#1d4ed8']
                                  : ['#38bdf8', '#2563eb', '#4f46e5']
                              }
                              start={{ x: 0, y: 0 }}
                              end={{ x: 1, y: 1 }}
                              style={styles.agentLaunchGradient}
                            >
                              <View style={styles.agentLaunchIconSlot}>
                                <MessageSquare size={16} color="#f8fafc" strokeWidth={2.2} />
                              </View>
                              <Text style={styles.agentLaunchButtonLabel}>
                                {t('toolRequest.chat')}
                              </Text>
                            </LinearGradient>
                          </TouchableOpacity>
                          <TouchableOpacity
                            style={[
                              styles.agentLaunchButton,
                              styles.agentLaunchMainButton,
                              isRestoringSession && styles.agentLaunchButtonDisabled,
                            ]}
                            onPress={() => onOpenAgentChat(agent, 'speak')}
                            disabled={isRestoringSession}
                            activeOpacity={0.9}
                            accessibilityLabel={t('mobileApp.agents.openSpeakFor', {
                              name: agent.name,
                            })}
                            accessibilityHint={t('mobileApp.agents.speakHint')}
                          >
                            <LinearGradient
                              colors={['#0f172a', '#1e293b']}
                              start={{ x: 0, y: 0 }}
                              end={{ x: 1, y: 1 }}
                              style={styles.agentLaunchGradient}
                            >
                              <View style={styles.agentLaunchIconSlot}>
                                <VoiceIconComponent size={16} color="#f8fafc" strokeWidth={2.2} />
                              </View>
                              <Text style={styles.agentLaunchButtonLabel}>
                                {t('webApp.appPortal.speak')}
                              </Text>
                            </LinearGradient>
                          </TouchableOpacity>
                        </View>
                      </View>
                    ))}
                  </View>
                </View>
              ))}
            </ScrollView>
          </View>
        )}
      </View>

      <View style={[styles.section, styles.homeBuildSection, { maxWidth: sectionMaxWidth }]}>
        <View style={styles.sectionHeader}>
          <Sparkles size={18} color="#38bdf8" strokeWidth={2.2} />
          <View>
            <Text style={styles.sectionTitle}>{t('home.buildSection.title')}</Text>
            <Text style={styles.sectionSubtitle}>{t('home.buildSection.subtitle')}</Text>
          </View>
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.buildButtonsScroller}
          style={styles.buildButtonsScrollView}
          accessibilityRole="scrollbar"
          accessibilityLabel={t('mobileApp.accessibility.builderShortcuts')}
        >
          <View style={styles.buildButtonsRow}>
            {homeBuildShortcuts.map(item => {
              const Icon = item.icon;
              return (
                <TouchableOpacity
                  key={item.key}
                  style={[
                    styles.buildButton,
                    {
                      width: buildCardSize,
                      minHeight: Math.max(90, buildCardSize * 0.5),
                    },
                    isRestoringSession && styles.buildButtonDisabled,
                  ]}
                  onPress={item.onPress}
                  activeOpacity={0.9}
                  disabled={isRestoringSession}
                >
                  <View
                    style={[
                      styles.buildButtonSurface,
                      isRestoringSession && styles.buildButtonSurfaceDisabled,
                    ]}
                  >
                    <View style={styles.buildButtonBody}>
                      <View style={styles.buildButtonHeader}>
                        <Icon size={18} color="#f8fafc" strokeWidth={2.2} />
                        <Text style={styles.buildButtonLabel}>{item.title}</Text>
                      </View>
                      <Text style={styles.buildButtonDescription} numberOfLines={3}>
                        {item.description}
                      </Text>
                    </View>
                    <View style={styles.buildButtonAction}>
                      <Text style={styles.buildButtonActionLabel}>{t('common.action.build')}</Text>
                      <ChevronRight size={14} color="#f8fafc" strokeWidth={2.2} />
                    </View>
                  </View>
                </TouchableOpacity>
              );
            })}
          </View>
        </ScrollView>
      </View>

      {hasPersistentComputerFooter ? (
        <View style={styles.homeSelectedComputerFooterContainer}>
          <View style={[styles.homeSelectedComputerRow, { maxWidth: sectionMaxWidth }]}>
            {currentComputerName ? (
              <View style={styles.homeSelectedComputerMeta}>
                <Text style={styles.homeSelectedComputerLabel} numberOfLines={1}>
                  {t('mobileApp.computer.selected', { name: currentComputerName })}
                </Text>
              </View>
            ) : null}
            {canSwitchComputers ? (
              <TouchableOpacity onPress={onSwitchComputers}>
                <Text style={styles.homeSelectedComputerSwitchLink}>
                  {t('mobileApp.computer.tapToSwitch')}
                </Text>
              </TouchableOpacity>
            ) : null}
          </View>
        </View>
      ) : null}
    </>
  );
}
