import { Image, Text, View } from 'react-native';

import { LinearGradient } from 'expo-linear-gradient';

export function MobileHomeBackgroundHero(props: {
  styles: Record<string, any>;
  backgroundSource: any;
  sectionMaxWidth: number;
  title: string;
  subtitle: string;
}) {
  const { styles, backgroundSource, sectionMaxWidth, title, subtitle } = props;

  return (
    <View style={[styles.section, styles.homeBackgroundHeroSection, { maxWidth: sectionMaxWidth }]}>
      <View style={styles.homeBackgroundHeroCard}>
        <Image
          source={backgroundSource}
          style={styles.homeBackgroundHeroImage}
          resizeMode="cover"
        />
        <LinearGradient
          colors={['rgba(8,15,30,0.18)', 'rgba(8,15,30,0.42)', 'rgba(8,15,30,0.82)']}
          locations={[0, 0.45, 1]}
          start={{ x: 0.5, y: 0 }}
          end={{ x: 0.5, y: 1 }}
          style={styles.homeBackgroundHeroOverlay}
        />
        <View style={styles.homeBackgroundHeroContent}>
          <Text style={styles.homeBackgroundHeroEyebrow}>Home</Text>
          <Text style={styles.homeBackgroundHeroTitle} numberOfLines={2}>
            {title}
          </Text>
          <Text style={styles.homeBackgroundHeroSubtitle} numberOfLines={2}>
            {subtitle}
          </Text>
        </View>
      </View>
    </View>
  );
}
