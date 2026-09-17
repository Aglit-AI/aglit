import { useMemo } from 'react';
import { Platform } from 'react-native';

import type { HomePersonalizationTheme } from '@aglit-ai/types';

type ChatLandingThemeStyles = {
  gradientColors: [string, string, string];
  heroCard: {
    borderWidth: number;
    borderColor: string;
    backgroundColor: string;
    borderRadius: number;
    paddingVertical: number;
    paddingHorizontal: number;
  };
  title: {
    fontFamily: string;
    letterSpacing: number;
    color?: string;
  };
  subtitle: {
    fontFamily: string;
    color?: string;
  };
  composer: {
    borderColor: string;
    backgroundColor: string;
  };
};

type UseChatLandingThemeStylesProps = {
  theme: HomePersonalizationTheme | null | undefined;
  desktopTitleFontFamily: string;
  desktopBodyFontFamily: string;
  desktopChatTitleFontFamily: string;
};

export function useChatLandingThemeStyles(
  props: UseChatLandingThemeStylesProps
): ChatLandingThemeStyles {
  const { theme, desktopTitleFontFamily, desktopBodyFontFamily, desktopChatTitleFontFamily } =
    props;

  return useMemo(() => {
    const scriptFontFamily = Platform.select({
      ios: 'Snell Roundhand',
      android: 'serif',
      default: desktopChatTitleFontFamily,
    });
    const titleFontFamily = theme?.titleFontFamily
      ? theme.titleFontFamily
      : theme?.titleFont === 'script'
        ? scriptFontFamily
        : theme?.titleFont === 'sans'
          ? desktopBodyFontFamily
          : desktopChatTitleFontFamily;
    const bodyFontFamily = theme?.bodyFontFamily
      ? theme.bodyFontFamily
      : theme?.bodyFont === 'script'
        ? scriptFontFamily
        : theme?.bodyFont === 'sans'
          ? desktopTitleFontFamily
          : desktopBodyFontFamily;

    const gradientColors: [string, string, string] =
      Array.isArray(theme?.buttonGradient) && theme.buttonGradient.length >= 3
        ? [theme.buttonGradient[0]!, theme.buttonGradient[1]!, theme.buttonGradient[2]!]
        : Array.isArray(theme?.accentGradient) && theme.accentGradient.length >= 3
          ? [theme.accentGradient[0]!, theme.accentGradient[1]!, theme.accentGradient[2]!]
          : theme?.accentPreset === 'ocean-mint'
            ? ['#0f766e', '#0891b2', '#14b8a6']
            : theme?.accentPreset === 'sunrise'
              ? ['#ea580c', '#f43f5e', '#f59e0b']
              : ['#2563eb', '#3b82f6', '#38bdf8'];

    const heroBorderColor = theme?.borderColor
      ? theme.borderColor
      : theme?.composerBorderColor
        ? theme.composerBorderColor
        : theme?.tintPreset === 'emerald'
          ? 'rgba(45,212,191,0.32)'
          : theme?.tintPreset === 'rose'
            ? 'rgba(251,113,133,0.28)'
            : theme?.tintPreset === 'amber'
              ? 'rgba(251,191,36,0.3)'
              : 'rgba(96,165,250,0.28)';
    const heroBackgroundColor = theme?.surfaceTint
      ? theme.surfaceTint
      : theme?.composerBackground
        ? theme.composerBackground
        : theme?.tintPreset === 'emerald'
          ? 'rgba(6,78,59,0.22)'
          : theme?.tintPreset === 'rose'
            ? 'rgba(76,5,25,0.2)'
            : theme?.tintPreset === 'amber'
              ? 'rgba(120,53,15,0.22)'
              : 'rgba(30,41,59,0.24)';

    return {
      gradientColors,
      heroCard: {
        borderWidth: 1,
        borderColor: heroBorderColor,
        backgroundColor: heroBackgroundColor,
        borderRadius: 26,
        paddingVertical: 10,
        paddingHorizontal: 12,
      },
      title: {
        fontFamily: titleFontFamily,
        letterSpacing: theme?.titleFontFamily || theme?.titleFont === 'script' ? 0.1 : -0.6,
        ...(theme?.titleColor ? { color: theme.titleColor } : {}),
      },
      subtitle: {
        fontFamily: bodyFontFamily,
        ...(theme?.subtitleColor ? { color: theme.subtitleColor } : {}),
      },
      composer: {
        borderColor: theme?.composerBorderColor ?? heroBorderColor,
        backgroundColor: theme?.composerBackground ?? heroBackgroundColor,
      },
    };
  }, [desktopBodyFontFamily, desktopChatTitleFontFamily, desktopTitleFontFamily, theme]);
}
