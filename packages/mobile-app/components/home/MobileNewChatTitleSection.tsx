import { useCallback, useRef, useState } from 'react';
import { Alert, Linking, Pressable, Text, TouchableOpacity, View } from 'react-native';

import { AlertTriangle, ChevronLeft, ChevronRight, Mail } from 'lucide-react-native';

import { mobileAppStyles } from '../../styles/mobileAppStyles';

type MobileNewChatTitleSectionProps = {
  styles: typeof mobileAppStyles;
  chatLandingThemeStyles: {
    title: Record<string, unknown>;
    subtitle: Record<string, unknown>;
    composer: Record<string, unknown>;
    gradientColors: [string, string, string];
  };
  chatLandingTitleLabel: string;
  chatLandingDescription: string;
  canCycleWorkspaceAgents: boolean;
  cycleWorkspaceAgent: (direction: -1 | 1) => void;
  selectedChatLandingAgentName: string;
  emailTriggerMailboxes: string[];
  showDemoDeviceHint: boolean;
};

export function MobileNewChatTitleSection({
  styles,
  chatLandingThemeStyles,
  chatLandingTitleLabel,
  chatLandingDescription,
  canCycleWorkspaceAgents,
  cycleWorkspaceAgent,
  selectedChatLandingAgentName,
  emailTriggerMailboxes,
  showDemoDeviceHint,
}: MobileNewChatTitleSectionProps) {
  const primaryEmailMailbox = emailTriggerMailboxes[0] ?? null;
  const showEmailTriggerHint = Boolean(primaryEmailMailbox);
  const emailHintAlertVisibleRef = useRef(false);
  const [isEmailHintAlertVisible, setIsEmailHintAlertVisible] = useState(false);

  const clearEmailHintAlertVisible = useCallback(() => {
    emailHintAlertVisibleRef.current = false;
    setIsEmailHintAlertVisible(false);
  }, []);

  const handleDemoHintPress = () => {
    Alert.alert(
      'Shared demo device',
      'This is a shared demo device for multiple companies. Do not enter passwords, secrets, or other sensitive information here because other companies may be able to see activity on this device.\n\nContact allen@aglit.ai if you want to hire a dedicated AI employee that uses a dedicated company computer.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Email Allen',
          onPress: () => {
            void Linking.openURL('mailto:allen@aglit.ai');
          },
        },
      ]
    );
  };

  const handleEmailHintPress = useCallback(() => {
    if (!primaryEmailMailbox) {
      return;
    }
    if (emailHintAlertVisibleRef.current) {
      return;
    }
    emailHintAlertVisibleRef.current = true;
    setIsEmailHintAlertVisible(true);

    const additionalMailboxCount = Math.max(0, emailTriggerMailboxes.length - 1);

    requestAnimationFrame(() => {
      Alert.alert(
        'Email this agent',
        `You can email ${primaryEmailMailbox} from your corporate email to ask ${selectedChatLandingAgentName} to run email-triggered tasks.${
          additionalMailboxCount > 0
            ? ` This agent also has ${additionalMailboxCount} other configured email address${
                additionalMailboxCount === 1 ? '' : 'es'
              }.`
            : ''
        }`,
        [
          { text: 'Cancel', style: 'cancel', onPress: clearEmailHintAlertVisible },
          {
            text: 'Open Mail',
            onPress: () => {
              clearEmailHintAlertVisible();
              void Linking.openURL(`mailto:${primaryEmailMailbox}`);
            },
          },
        ],
        {
          onDismiss: clearEmailHintAlertVisible,
        },
      );
    });
  }, [
    clearEmailHintAlertVisible,
    emailTriggerMailboxes.length,
    primaryEmailMailbox,
    selectedChatLandingAgentName,
  ]);

  return (
    <View style={styles.chatLandingTopSection}>
      <View style={styles.chatLandingTitleRow}>
        <TouchableOpacity
          style={[
            styles.chatLandingAgentSwitchButton,
            !canCycleWorkspaceAgents && styles.chatLandingAgentSwitchButtonDisabled,
          ]}
          onPress={() => cycleWorkspaceAgent(-1)}
          activeOpacity={0.85}
          disabled={!canCycleWorkspaceAgents}
          accessibilityRole="button"
          accessibilityLabel="View previous agent"
          hitSlop={{ top: 8, right: 8, bottom: 8, left: 8 }}
        >
          <ChevronLeft size={15} color="#94a3b8" strokeWidth={2.2} />
        </TouchableOpacity>
        <View style={styles.chatLandingTitleTextWrap}>
          <View style={styles.chatLandingTitleInlineRow}>
            <Text style={[styles.chatLandingTitle, chatLandingThemeStyles.title]} numberOfLines={2}>
              {chatLandingTitleLabel}
            </Text>
            {showDemoDeviceHint ? (
              <TouchableOpacity
                style={[styles.chatLandingTitleHintButton, styles.chatLandingTitleHintWarningButton]}
                onPress={handleDemoHintPress}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityLabel="Show shared demo device disclaimer"
                hitSlop={{ top: 8, right: 8, bottom: 8, left: 8 }}
              >
                <AlertTriangle
                  size={16}
                  color="#fbbf24"
                  strokeWidth={2.2}
                />
              </TouchableOpacity>
            ) : null}
            {showEmailTriggerHint ? (
              <Pressable
                style={({ pressed }) => [
                  styles.chatLandingTitleHintButton,
                  (pressed || isEmailHintAlertVisible) && styles.chatLandingTitleHintButtonActive,
                ]}
                onPress={handleEmailHintPress}
                disabled={isEmailHintAlertVisible}
                accessibilityRole="button"
                accessibilityLabel={`Show email access hint for ${selectedChatLandingAgentName}`}
                hitSlop={{ top: 8, right: 8, bottom: 8, left: 8 }}
              >
                <Mail size={16} color="#7dd3fc" strokeWidth={2.2} />
              </Pressable>
            ) : null}
          </View>
        </View>
        <TouchableOpacity
          style={[
            styles.chatLandingAgentSwitchButton,
            !canCycleWorkspaceAgents && styles.chatLandingAgentSwitchButtonDisabled,
          ]}
          onPress={() => cycleWorkspaceAgent(1)}
          activeOpacity={0.85}
          disabled={!canCycleWorkspaceAgents}
          accessibilityRole="button"
          accessibilityLabel="View next agent"
          hitSlop={{ top: 8, right: 8, bottom: 8, left: 8 }}
        >
          <ChevronRight size={15} color="#94a3b8" strokeWidth={2.2} />
        </TouchableOpacity>
      </View>
      <Text style={[styles.chatLandingSubtitle, chatLandingThemeStyles.subtitle]}>
        {chatLandingDescription}
      </Text>
    </View>
  );
}
