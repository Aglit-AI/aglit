import type { ImageSourcePropType } from 'react-native';
import { Image, Text, TouchableOpacity, View } from 'react-native';

import { ChevronDown, Menu, UserCircle2 } from 'lucide-react-native';

type MobileTopBarProps = {
  styles: Record<string, any>;
  badgeTitle: string;
  badgeSubtitle: string;
  logoSource: ImageSourcePropType;
  logoUsesWorkspaceIcon: boolean;
  isRestoringSession: boolean;
  onOpenNav: () => void;
  onOpenWorkspacePicker: () => void;
  onOpenAccount: () => void;
  accountAccessibilityLabel: string;
};

export function MobileTopBar({
  styles,
  badgeTitle,
  badgeSubtitle,
  logoSource,
  logoUsesWorkspaceIcon,
  isRestoringSession,
  onOpenNav,
  onOpenWorkspacePicker,
  onOpenAccount,
  accountAccessibilityLabel,
}: MobileTopBarProps) {
  return (
    <View style={styles.topBar}>
      <TouchableOpacity
        style={styles.menuTrigger}
        onPress={onOpenNav}
        accessibilityRole="button"
        accessibilityLabel="Open navigation menu"
      >
        <Menu size={22} color="#e2e8f0" strokeWidth={2.2} />
      </TouchableOpacity>
      <View style={styles.topBarBrandWrapper}>
        <TouchableOpacity
          style={styles.topBarAglitSelector}
          onPress={onOpenWorkspacePicker}
          activeOpacity={0.88}
          accessibilityRole="button"
          accessibilityLabel="Select workspace"
        >
          <Image
            source={logoSource}
            style={[
              styles.topBarAglitSelectorLogo,
              logoUsesWorkspaceIcon ? styles.topBarAglitSelectorLogoImage : null,
            ]}
            resizeMode="contain"
          />
          <View style={styles.topBarAglitSelectorText}>
            <Text style={styles.topBarAglitSelectorSubtitle} numberOfLines={1}>
              {badgeTitle}
            </Text>
            <Text style={styles.topBarAglitSelectorTitle} numberOfLines={1}>
              {badgeSubtitle}
            </Text>
          </View>
          <ChevronDown size={15} color="#7dd3fc" strokeWidth={2.2} />
        </TouchableOpacity>
      </View>
      <TouchableOpacity
        style={[styles.accountTrigger, isRestoringSession && styles.menuTriggerDisabled]}
        onPress={onOpenAccount}
        disabled={isRestoringSession}
        accessibilityRole="button"
        accessibilityLabel={accountAccessibilityLabel}
      >
        <UserCircle2 size={22} color="#e2e8f0" strokeWidth={2.2} />
      </TouchableOpacity>
    </View>
  );
}
