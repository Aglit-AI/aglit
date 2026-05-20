import type { ComponentType, RefObject } from 'react';
import { ActivityIndicator, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import type {
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollView as ScrollViewType,
} from 'react-native';

import { LinearGradient } from 'expo-linear-gradient';
import { MessageSquare, Sparkles, WifiOff } from 'lucide-react-native';

import { useMobileTaskRunner } from '../../hooks/useMobileTaskRunner';
import type { TypedTFunction } from '../../i18n';
import { mobileAppStyles } from '../../styles/mobileAppStyles';
import type { AgentSummary } from '../../types/mobileApp';

type MobileHomeAgentsSectionProps = {
  styles: typeof mobileAppStyles;
  t: TypedTFunction;
  sectionMaxWidth: number;
  themeStyles: {
    gradientColors: [string, string, string];
  };
  agentsSectionTitle: string;
  agentsLoading: boolean;
  agentsError: string | null;
  displayedAgents: AgentSummary[];
  agentPages: AgentSummary[][];
  agentsPagerRef: RefObject<ScrollViewType | null>;
  agentPageWidth: number;
  agentCardWidth: number | `${number}%`;
  handleAgentsPagerMomentumEnd: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  openTwoFactorDialogForDevice: (
    deviceId: string | null,
    options?: { allowAnyDevice?: boolean }
  ) => void;
  openAgentChat: (agent: AgentSummary, mode?: 'chat' | 'speak' | 'voice') => void;
  VoiceIconComponent: ComponentType<{
    size?: number;
    color?: string;
    strokeWidth?: number;
  }>;
  CONNECTION_LOST: string;
  DEVICE_SETUP_REQUIRED: string;
  DESKTOP_UNREACHABLE: string;
};

export function MobileHomeAgentsSection({
  styles,
  t,
  sectionMaxWidth,
  themeStyles,
  agentsSectionTitle,
  agentsLoading,
  agentsError,
  displayedAgents,
  agentPages,
  agentsPagerRef,
  agentPageWidth,
  agentCardWidth,
  handleAgentsPagerMomentumEnd,
  openTwoFactorDialogForDevice,
  openAgentChat,
  VoiceIconComponent,
  CONNECTION_LOST,
  DEVICE_SETUP_REQUIRED,
  DESKTOP_UNREACHABLE,
}: MobileHomeAgentsSectionProps) {
  const { isRestoringSession } = useMobileTaskRunner();

  return (
    <View style={[styles.section, styles.homeAgentsSection, { maxWidth: sectionMaxWidth }]}>
      <View style={styles.sectionHeader}>
        <Sparkles size={18} color={themeStyles.gradientColors[0]} strokeWidth={2.2} />
        <View>
          <Text style={styles.sectionTitle}>{agentsSectionTitle}</Text>
          <Text style={styles.sectionSubtitle}>{t('home.agentsSection.subtitle')}</Text>
        </View>
      </View>

      {isRestoringSession ? (
        <View style={styles.agentsMessage}>
          <ActivityIndicator size="small" color={themeStyles.gradientColors[0]} />
          <Text style={styles.menuLoaderLabel}>{t('mobile.connectingToDesktop')}</Text>
        </View>
      ) : agentsLoading ? (
        <View style={styles.agentsMessage}>
          <ActivityIndicator size="small" color={themeStyles.gradientColors[0]} />
          <Text style={styles.menuLoaderLabel}>{t('mobile.loadingAgents')}</Text>
        </View>
      ) : agentsError ? (
        <TouchableOpacity
          style={styles.menuError}
          onPress={() => openTwoFactorDialogForDevice(null, { allowAnyDevice: true })}
          activeOpacity={0.7}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <WifiOff size={16} color="#94a3b8" strokeWidth={2.2} />
            <Text style={[styles.menuErrorText, { color: '#94a3b8' }]}>
              {agentsError === CONNECTION_LOST
                ? t('mobile.connectionLostTapReconnect')
                : agentsError === DEVICE_SETUP_REQUIRED || agentsError === DESKTOP_UNREACHABLE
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
            onMomentumScrollEnd={handleAgentsPagerMomentumEnd}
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
                        <Text style={styles.agentCardTitle} numberOfLines={1} ellipsizeMode="tail">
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
                          onPress={() => openAgentChat(agent, 'chat')}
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
                                : themeStyles.gradientColors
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
                          onPress={() => openAgentChat(agent, 'speak')}
                          disabled={isRestoringSession}
                          activeOpacity={0.9}
                          accessibilityLabel={t('mobileApp.agents.openSpeakFor', {
                            name: agent.name,
                          })}
                          accessibilityHint={t('mobileApp.agents.speakHint')}
                        >
                          <LinearGradient
                            colors={[themeStyles.gradientColors[2], '#1e293b']}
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
  );
}
