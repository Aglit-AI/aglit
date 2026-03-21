import { Image, Text, View } from 'react-native';

import { mobileAppStyles } from '../../styles/mobileAppStyles';

export type LogoBadgeVariant = 'hero' | 'topbar';

type LogoBadgeProps = {
  variant?: LogoBadgeVariant;
};

export function LogoBadge({ variant = 'hero' }: LogoBadgeProps) {
  return (
    <View
      style={[
        mobileAppStyles.logoBadge,
        variant === 'hero' ? mobileAppStyles.logoBadgeHero : mobileAppStyles.logoBadgeTopBar,
      ]}
    >
      <Image
        source={require('../../assets/icon-trimmed.png')}
        style={[
          mobileAppStyles.logoBadgeLogo,
          variant === 'hero'
            ? mobileAppStyles.logoBadgeLogoHero
            : mobileAppStyles.logoBadgeLogoTopBar,
        ]}
        resizeMode="contain"
      />
      <Text
        style={[
          mobileAppStyles.logoBadgeText,
          variant === 'hero'
            ? mobileAppStyles.logoBadgeTextHero
            : mobileAppStyles.logoBadgeTextTopBar,
        ]}
      >
        Aglit AI
      </Text>
    </View>
  );
}
