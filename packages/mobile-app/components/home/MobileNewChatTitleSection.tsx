import { Text, TouchableOpacity, View } from 'react-native';

import { ChevronLeft, ChevronRight } from 'lucide-react-native';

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
};

export function MobileNewChatTitleSection({
  styles,
  chatLandingThemeStyles,
  chatLandingTitleLabel,
  chatLandingDescription,
  canCycleWorkspaceAgents,
  cycleWorkspaceAgent,
}: MobileNewChatTitleSectionProps) {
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
          <Text style={[styles.chatLandingTitle, chatLandingThemeStyles.title]} numberOfLines={2}>
            {chatLandingTitleLabel}
          </Text>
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
