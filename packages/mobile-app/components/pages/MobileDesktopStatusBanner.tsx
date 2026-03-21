import { Text, TouchableOpacity, View } from 'react-native';

import { ChevronRight, WifiOff } from 'lucide-react-native';

type MobileDesktopStatusBannerProps = {
  styles: Record<string, any>;
  title: string;
  body: string;
  onPress: () => void;
  maxWidth?: number;
  wrapInSection?: boolean;
};

export function MobileDesktopStatusBanner({
  styles,
  title,
  body,
  onPress,
  maxWidth,
  wrapInSection = false,
}: MobileDesktopStatusBannerProps) {
  const containerStyle = wrapInSection
    ? [styles.section, styles.mobileStatusBanner, maxWidth ? { maxWidth } : null]
    : styles.mobileStatusBanner;

  return (
    <TouchableOpacity style={containerStyle} onPress={onPress} activeOpacity={0.8}>
      <View style={styles.mobileStatusBannerIconWrap}>
        <WifiOff size={16} color="#fbbf24" strokeWidth={2.2} />
      </View>
      <View style={styles.mobileStatusBannerTextWrap}>
        <Text style={styles.mobileStatusBannerTitle}>{title}</Text>
        <Text style={styles.mobileStatusBannerBody}>{body}</Text>
      </View>
      <ChevronRight size={16} color="#94a3b8" strokeWidth={2.2} />
    </TouchableOpacity>
  );
}
