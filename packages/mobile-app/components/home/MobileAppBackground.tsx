import { useState } from 'react';
import type { ImageSourcePropType } from 'react-native';
import {
  ActivityIndicator,
  Image,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  TouchableWithoutFeedback,
  View,
} from 'react-native';
import Svg, { Defs, Line, Pattern, RadialGradient, Rect, Stop } from 'react-native-svg';

import { LinearGradient } from 'expo-linear-gradient';
import { MapPin, Sparkles, X } from 'lucide-react-native';

type ActiveBackgroundDetails = {
  title: string;
  prompt: string | null;
  locationLabel: string | null;
  specialEventLabel: string | null;
  imageGenProvider: string | null;
  originalImageUrl: string | null;
  hasDetails: boolean;
};

type MobileAppBackgroundProps = {
  hasSession: boolean;
  backgroundSource?: ImageSourcePropType | null;
  backgroundKey?: string;
  backgroundLoading?: boolean;
  activeBackgroundDetails?: ActiveBackgroundDetails | null;
  windowWidth: number;
  windowHeight: number;
};

export function MobileAppBackground({
  hasSession,
  backgroundSource,
  backgroundKey,
  backgroundLoading,
  activeBackgroundDetails,
  windowWidth,
  windowHeight,
}: MobileAppBackgroundProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const showCaption = Boolean(activeBackgroundDetails?.prompt);

  return (
    <>
      <View style={styles.gradientBackground} />

      {hasSession && backgroundSource ? (
        <View pointerEvents="none" style={styles.personalizedBackgroundLayer}>
          <Image
            key={backgroundKey ?? 'mobile-app-background'}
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

      {hasSession && backgroundLoading ? (
        <View pointerEvents="none" style={styles.loadingOverlay}>
          <View style={styles.loadingCard}>
            <View style={styles.loadingOrb} />
            <ActivityIndicator size="small" color="#7dd3fc" />
            <Text style={styles.loadingTitle}>Loading desktop background</Text>
            <Text style={styles.loadingBody}>Decrypting your personalized backdrop</Text>
          </View>
        </View>
      ) : null}

      {hasSession && showCaption ? (
        <View style={styles.captionDock}>
          <TouchableOpacity
            activeOpacity={0.86}
            onPress={() => {
              if (activeBackgroundDetails?.hasDetails) {
                setDetailsOpen(true);
              }
            }}
            style={styles.captionButton}
          >
            <Text style={styles.captionText} numberOfLines={3}>
              {activeBackgroundDetails?.prompt}
            </Text>
          </TouchableOpacity>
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

      <Modal
        transparent
        animationType="fade"
        visible={detailsOpen}
        onRequestClose={() => setDetailsOpen(false)}
      >
        <TouchableWithoutFeedback onPress={() => setDetailsOpen(false)}>
          <View style={styles.detailsOverlay}>
            <TouchableWithoutFeedback>
              <View style={styles.detailsSheet}>
                <View style={styles.detailsHeader}>
                  <View style={styles.detailsHeaderText}>
                    <Text style={styles.detailsTitle}>
                      {activeBackgroundDetails?.title ?? 'Background Remix'}
                    </Text>
                    {activeBackgroundDetails?.locationLabel ? (
                      <View style={styles.detailsMetaRow}>
                        <MapPin size={13} color="#7dd3fc" strokeWidth={2.2} />
                        <Text style={styles.detailsMetaText}>
                          {activeBackgroundDetails.locationLabel}
                        </Text>
                      </View>
                    ) : null}
                    {activeBackgroundDetails?.imageGenProvider ? (
                      <Text style={styles.detailsMetaText}>
                        Generated with {activeBackgroundDetails.imageGenProvider}
                      </Text>
                    ) : null}
                  </View>
                  <TouchableOpacity
                    style={styles.detailsCloseButton}
                    onPress={() => setDetailsOpen(false)}
                    activeOpacity={0.86}
                  >
                    <X size={16} color="#cbd5e1" strokeWidth={2.3} />
                  </TouchableOpacity>
                </View>

                {activeBackgroundDetails?.originalImageUrl ? (
                  <View style={styles.originalImageFrame}>
                    <Image
                      source={{ uri: activeBackgroundDetails.originalImageUrl }}
                      style={styles.originalImage}
                      resizeMode="contain"
                    />
                  </View>
                ) : null}

                {activeBackgroundDetails?.prompt ? (
                  <View style={styles.detailsPromptSection}>
                    <View style={styles.detailsPromptLabelRow}>
                      <Sparkles size={12} color="#7dd3fc" strokeWidth={2.2} />
                      <Text style={styles.detailsPromptLabel}>Prompt</Text>
                    </View>
                    <Text style={styles.detailsPromptText}>{activeBackgroundDetails.prompt}</Text>
                  </View>
                ) : null}
              </View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </Modal>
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
  loadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
  loadingCard: {
    width: '100%',
    maxWidth: 280,
    alignItems: 'center',
    gap: 10,
    borderRadius: 28,
    borderWidth: 1,
    borderColor: 'rgba(125,211,252,0.22)',
    backgroundColor: 'rgba(6,18,36,0.56)',
    paddingVertical: 24,
    paddingHorizontal: 20,
    shadowColor: '#38bdf8',
    shadowOpacity: 0.18,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 12 },
    elevation: 8,
  },
  loadingOrb: {
    width: 56,
    height: 56,
    borderRadius: 999,
    backgroundColor: 'rgba(56,189,248,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(125,211,252,0.28)',
    marginBottom: 4,
  },
  loadingTitle: {
    color: '#f8fafc',
    fontSize: 15,
    lineHeight: 19,
    fontWeight: '700',
    textAlign: 'center',
  },
  loadingBody: {
    color: 'rgba(191,219,254,0.88)',
    fontSize: 12.5,
    lineHeight: 17,
    textAlign: 'center',
  },
  captionDock: {
    position: 'absolute',
    left: 18,
    right: 88,
    bottom: 18,
  },
  captionButton: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
  },
  captionText: {
    color: 'rgba(255,255,255,0.9)',
    fontSize: 12,
    lineHeight: 19,
    fontStyle: 'italic',
    textDecorationLine: 'underline',
    textDecorationColor: 'rgba(255,255,255,0.24)',
    textShadowColor: 'rgba(2,6,23,0.82)',
    textShadowOffset: { width: 0, height: 6 },
    textShadowRadius: 18,
  },
  detailsOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(2,6,23,0.7)',
    paddingHorizontal: 16,
    paddingBottom: 24,
    paddingTop: 40,
  },
  detailsSheet: {
    borderRadius: 24,
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.18)',
    backgroundColor: 'rgba(4,13,27,0.94)',
    padding: 18,
    shadowColor: '#020617',
    shadowOpacity: 0.48,
    shadowRadius: 28,
    shadowOffset: { width: 0, height: 16 },
    elevation: 12,
  },
  detailsHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  detailsHeaderText: {
    flex: 1,
    minWidth: 0,
  },
  detailsTitle: {
    color: '#fff',
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '700',
  },
  detailsMetaRow: {
    marginTop: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  detailsMetaText: {
    marginTop: 6,
    color: 'rgba(203,213,225,0.9)',
    fontSize: 12,
    lineHeight: 16,
  },
  detailsCloseButton: {
    width: 30,
    height: 30,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.22)',
    backgroundColor: 'rgba(15,23,42,0.75)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  originalImageFrame: {
    marginTop: 16,
    overflow: 'hidden',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(51,65,85,0.78)',
    backgroundColor: 'rgba(2,6,23,0.72)',
  },
  originalImage: {
    width: '100%',
    height: 220,
  },
  detailsPromptSection: {
    marginTop: 16,
  },
  detailsPromptLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  detailsPromptLabel: {
    color: '#7dd3fc',
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 1.1,
  },
  detailsPromptText: {
    marginTop: 8,
    color: 'rgba(226,232,240,0.96)',
    fontSize: 13,
    lineHeight: 20,
  },
});
