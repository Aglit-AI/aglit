import type { ImageSourcePropType } from 'react-native';
import { Image, StyleSheet, View } from 'react-native';
import Svg, { Defs, Line, Pattern, RadialGradient, Rect, Stop } from 'react-native-svg';

import { LinearGradient } from 'expo-linear-gradient';

type MobileAppBackgroundProps = {
  hasSession: boolean;
  backgroundSource?: ImageSourcePropType | null;
  windowWidth: number;
  windowHeight: number;
};

export function MobileAppBackground({
  hasSession,
  backgroundSource,
  windowWidth,
  windowHeight,
}: MobileAppBackgroundProps) {
  return (
    <>
      <View style={styles.gradientBackground} />

      {hasSession && backgroundSource ? (
        <View pointerEvents="none" style={styles.personalizedBackgroundLayer}>
          <Image
            source={backgroundSource}
            style={styles.personalizedBackgroundImage}
            resizeMode="cover"
          />
          <LinearGradient
            colors={['rgba(2,6,23,0.02)', 'rgba(2,6,23,0.12)', 'rgba(2,6,23,0.42)']}
            locations={[0, 0.52, 1]}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 1 }}
            style={StyleSheet.absoluteFillObject}
          />
        </View>
      ) : null}

      <View pointerEvents="none" style={styles.cosmosAtmosphereLayer}>
        <Svg width={windowWidth} height={windowHeight} style={StyleSheet.absoluteFill}>
          <Defs>
            <RadialGradient id="mobileCosmosGlowLeft" cx="14%" cy="12%" rx="58%" ry="46%">
              <Stop offset="0%" stopColor="#38bdf8" stopOpacity="0.14" />
              <Stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
            </RadialGradient>
            <RadialGradient id="mobileCosmosGlowRight" cx="86%" cy="86%" rx="56%" ry="48%">
              <Stop offset="0%" stopColor="#2563eb" stopOpacity="0.16" />
              <Stop offset="100%" stopColor="#2563eb" stopOpacity="0" />
            </RadialGradient>
          </Defs>
          <Rect width={windowWidth} height={windowHeight} fill="url(#mobileCosmosGlowLeft)" />
          <Rect width={windowWidth} height={windowHeight} fill="url(#mobileCosmosGlowRight)" />
        </Svg>
      </View>

      <View pointerEvents="none" style={styles.gridLayer}>
        <Svg width={windowWidth} height={windowHeight} style={StyleSheet.absoluteFill}>
          <Defs>
            <Pattern id="mobileGrid" width="100" height="100" patternUnits="userSpaceOnUse">
              <Line
                x1="0"
                y1="0"
                x2="0"
                y2="100"
                stroke="#7dd3fc"
                strokeWidth="1"
                opacity="0.035"
              />
              <Line
                x1="0"
                y1="0"
                x2="100"
                y2="0"
                stroke="#7dd3fc"
                strokeWidth="1"
                opacity="0.035"
              />
            </Pattern>
          </Defs>
          <Rect width={windowWidth} height={windowHeight} fill="url(#mobileGrid)" />
        </Svg>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  personalizedBackgroundLayer: {
    ...StyleSheet.absoluteFillObject,
  },
  personalizedBackgroundImage: {
    ...StyleSheet.absoluteFillObject,
    opacity: 0.72,
  },
  gradientBackground: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#020617',
  },
  cosmosAtmosphereLayer: {
    ...StyleSheet.absoluteFillObject,
    pointerEvents: 'none',
  },
  gridLayer: {
    ...StyleSheet.absoluteFillObject,
    pointerEvents: 'none',
  },
});
