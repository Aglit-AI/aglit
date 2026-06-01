import type { ImageSourcePropType } from 'react-native';
import { ActivityIndicator, Image, Text, TouchableOpacity, View } from 'react-native';
import { useEffect, useMemo, useState } from 'react';

import { ChevronDown, Menu, User, UserCircle2 } from 'lucide-react-native';

type MobileTopBarProps = {
  styles: Record<string, any>;
  badgeTitle: string;
  badgeSubtitle: string;
  currentComputerName: string | null;
  currentComputerNameLoading: boolean;
  logoSource: ImageSourcePropType;
  logoUsesWorkspaceIcon: boolean;
  logoUsesPersonalIcon: boolean;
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
  currentComputerName,
  currentComputerNameLoading,
  logoSource,
  logoUsesWorkspaceIcon,
  logoUsesPersonalIcon,
  isRestoringSession,
  onOpenNav,
  onOpenWorkspacePicker,
  onOpenAccount,
  accountAccessibilityLabel,
}: MobileTopBarProps) {
  const [logoLoadFailed, setLogoLoadFailed] = useState(false);
  const logoSourceKey = useMemo(() => {
    if (typeof logoSource === 'number') {
      return `asset:${logoSource}`;
    }
    if (logoSource && typeof logoSource === 'object' && 'uri' in logoSource) {
      return `uri:${String(logoSource.uri ?? '')}`;
    }
    return 'unknown';
  }, [logoSource]);

  useEffect(() => {
    setLogoLoadFailed(false);
  }, [logoSourceKey]);

  const formatMiddleTruncatedComputerName = (value: string | null): string | null => {
    const trimmed = value?.trim();
    if (!trimmed) {
      return null;
    }
    if (/^[a-f0-9]{12,}$/i.test(trimmed)) {
      return null;
    }
    const maxChars = 18;
    if (trimmed.length <= maxChars) {
      return trimmed;
    }
    const separator = '...';
    const headCount = Math.ceil((maxChars - separator.length) / 2);
    const tailCount = Math.floor((maxChars - separator.length) / 2);
    return `${trimmed.slice(0, headCount)}${separator}${trimmed.slice(trimmed.length - tailCount)}`;
  };

  const topBarComputerName = formatMiddleTruncatedComputerName(currentComputerName);
  const topBarComputerLabel = topBarComputerName || 'Computer';
  const resolvedLogoSource = logoLoadFailed
    ? require('../../assets/icon-trimmed.png')
    : logoSource;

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
          accessibilityLabel="Select desktop and workspace"
        >
          {logoUsesPersonalIcon ? (
            <View style={[styles.topBarAglitSelectorLogo, styles.topBarAglitSelectorLogoIcon]}>
              <User size={17} color="#38bdf8" strokeWidth={2.2} />
            </View>
          ) : (
            <Image
              source={resolvedLogoSource}
              style={[
                styles.topBarAglitSelectorLogo,
                logoUsesWorkspaceIcon && !logoLoadFailed
                  ? styles.topBarAglitSelectorLogoImage
                  : null,
              ]}
              resizeMode="contain"
              onError={() => setLogoLoadFailed(true)}
            />
          )}
          <View style={styles.topBarAglitSelectorText}>
            {currentComputerNameLoading ? (
              <View style={styles.topBarAglitSelectorLoadingRow}>
                <ActivityIndicator size="small" color="#38bdf8" />
                <Text style={styles.topBarAglitSelectorSubtitle} numberOfLines={1}>
                  Loading computer
                </Text>
              </View>
            ) : (
              <Text style={styles.topBarAglitSelectorSubtitle} numberOfLines={1}>
                {topBarComputerLabel}
              </Text>
            )}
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
