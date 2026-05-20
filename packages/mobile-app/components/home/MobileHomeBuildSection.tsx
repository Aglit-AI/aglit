import { ScrollView, Text, TouchableOpacity, View } from 'react-native';

import { ChevronRight, Sparkles } from 'lucide-react-native';

import { useMobileTaskRunner } from '../../hooks/useMobileTaskRunner';
import type { TypedTFunction } from '../../i18n';
import type { HomeBuildShortcutItem } from '../../stores/mobile-dashboard-page-store';
import { mobileAppStyles } from '../../styles/mobileAppStyles';

type MobileHomeBuildSectionProps = {
  styles: typeof mobileAppStyles;
  t: TypedTFunction;
  sectionMaxWidth: number;
  themeStyles: {
    gradientColors: [string, string, string];
  };
  homeBuildShortcuts: HomeBuildShortcutItem[];
  buildCardSize: number;
};

export function MobileHomeBuildSection({
  styles,
  t,
  sectionMaxWidth,
  themeStyles,
  homeBuildShortcuts,
  buildCardSize,
}: MobileHomeBuildSectionProps) {
  const { isRestoringSession } = useMobileTaskRunner();

  return (
    <View style={[styles.section, styles.homeBuildSection, { maxWidth: sectionMaxWidth }]}>
      <View style={styles.sectionHeader}>
        <Sparkles size={18} color={themeStyles.gradientColors[0]} strokeWidth={2.2} />
        <View>
          <Text style={styles.sectionTitle}>{t('home.buildSection.title')}</Text>
          <Text style={styles.sectionSubtitle}>{t('home.buildSection.subtitle')}</Text>
        </View>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.buildButtonsScroller}
        style={styles.buildButtonsScrollView}
        accessibilityRole="scrollbar"
        accessibilityLabel={t('mobileApp.accessibility.builderShortcuts')}
      >
        <View style={styles.buildButtonsRow}>
          {homeBuildShortcuts.map(item => {
            const Icon = item.icon;
            return (
              <TouchableOpacity
                key={item.key}
                style={[
                  styles.buildButton,
                  {
                    width: buildCardSize,
                    minHeight: Math.max(90, buildCardSize * 0.5),
                  },
                  isRestoringSession && styles.buildButtonDisabled,
                ]}
                onPress={item.onPress}
                activeOpacity={0.9}
                disabled={isRestoringSession}
              >
                <View
                  style={[
                    styles.buildButtonSurface,
                    isRestoringSession && styles.buildButtonSurfaceDisabled,
                  ]}
                >
                  <View style={styles.buildButtonBody}>
                    <View style={styles.buildButtonHeader}>
                      <Icon size={18} color={themeStyles.gradientColors[2]} strokeWidth={2.2} />
                      <Text style={styles.buildButtonLabel}>{item.title}</Text>
                    </View>
                    <Text style={styles.buildButtonDescription} numberOfLines={3}>
                      {item.description}
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.buildButtonAction,
                      {
                        borderColor: `${themeStyles.gradientColors[1]}80`,
                        backgroundColor: `${themeStyles.gradientColors[0]}26`,
                      },
                    ]}
                  >
                    <Text style={styles.buildButtonActionLabel}>{t('common.action.build')}</Text>
                    <ChevronRight size={14} color="#f8fafc" strokeWidth={2.2} />
                  </View>
                </View>
              </TouchableOpacity>
            );
          })}
        </View>
      </ScrollView>
    </View>
  );
}
