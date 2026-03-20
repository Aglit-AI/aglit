import type { ComponentType, MutableRefObject } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';

import { ChevronLeft, ChevronRight, WifiOff } from 'lucide-react-native';

import type { TypedTFunction } from '../../i18n';
import { ChatLandingSuggestionControls } from '../home/ChatLandingSuggestionControls';
import { MobileChatLandingComposer } from '../home/MobileChatLandingComposer';
import { MobileChatLandingSuggestionRail } from '../home/MobileChatLandingSuggestionRail';
import { MobileHomeMusicPlayer } from '../home/MobileHomeMusicPlayer';
import type {
  MobileChatLandingMusicPreview,
  MobileChatLandingSuggestionItem,
} from '../home/chatLandingSuggestions';

type MobileNewChatPageProps = {
  styles: Record<string, any>;
  sectionMaxWidth: number;
  windowHeight: number;
  title: string;
  description: string;
  canCycleAgents: boolean;
  onSelectPreviousAgent: () => void;
  onSelectNextAgent: () => void;
  themeStyles: {
    title: Record<string, unknown>;
    subtitle: Record<string, unknown>;
    composer: Record<string, unknown>;
    gradientColors: [string, string, string];
  };
  draft: string;
  onDraftChange: (value: string) => void;
  agentName: string;
  placeholderText?: string;
  submitting: boolean;
  onOpenAttachments: () => void;
  onOpenVoice: () => void;
  onSubmit: () => void;
  VoiceIconComponent: ComponentType<{ size: number; color: string; strokeWidth: number }>;
  suggestionItems: MobileChatLandingSuggestionItem[];
  musicPreview: MobileChatLandingMusicPreview | null;
  musicPlaylist?: MobileChatLandingMusicPreview[];
  imageRequestHeaders?: Record<string, string>;
  ignorePressUntilRef: MutableRefObject<number>;
  onRailInteractionStart: () => void;
  onRailInteractionEnd: () => void;
  onNeedMoreItems: () => void;
  showSuggestionControls: boolean;
  refreshingSuggestions: boolean;
  personalizationRunning: boolean;
  personalizeDialogOpen: boolean;
  onOpenPersonalizeDialog: () => void;
  onClosePersonalizeDialog: () => void;
  onShuffleSuggestions: () => void;
  onPersonalizeSuggestions: () => void;
  t: TypedTFunction;
  statusReason: string | null;
  onOpenReconnect: () => void;
  connectionLostReason: string;
  deviceSetupRequiredReason: string;
  desktopUnreachableReason: string;
  hasPersistentComputerFooter: boolean;
  currentComputerName: string | null;
  canSwitchComputers: boolean;
  onSwitchComputers: () => void;
};

export function MobileNewChatPage({
  styles,
  sectionMaxWidth,
  windowHeight,
  title,
  description,
  canCycleAgents,
  onSelectPreviousAgent,
  onSelectNextAgent,
  themeStyles,
  draft,
  onDraftChange,
  agentName,
  placeholderText,
  submitting,
  onOpenAttachments,
  onOpenVoice,
  onSubmit,
  VoiceIconComponent,
  suggestionItems,
  musicPreview,
  musicPlaylist,
  imageRequestHeaders,
  ignorePressUntilRef,
  onRailInteractionStart,
  onRailInteractionEnd,
  onNeedMoreItems,
  showSuggestionControls,
  refreshingSuggestions,
  personalizationRunning,
  personalizeDialogOpen,
  onOpenPersonalizeDialog,
  onClosePersonalizeDialog,
  onShuffleSuggestions,
  onPersonalizeSuggestions,
  t,
  statusReason,
  onOpenReconnect,
  connectionLostReason,
  deviceSetupRequiredReason,
  desktopUnreachableReason,
  hasPersistentComputerFooter,
  currentComputerName,
  canSwitchComputers,
  onSwitchComputers,
}: MobileNewChatPageProps) {
  const showDesktopStatusBanner =
    statusReason === connectionLostReason ||
    statusReason === deviceSetupRequiredReason ||
    statusReason === desktopUnreachableReason;
  const statusTitle =
    statusReason === connectionLostReason
      ? t('mobile.twoFactor.connectionLost')
      : t('mobile.twoFactor.desktopUnreachable');
  const statusBody =
    statusReason === connectionLostReason
      ? t('mobile.connectionLostTapReconnect')
      : t('mobile.desktopUnavailableTapSetup');

  return (
    <View
      style={[
        styles.chatLandingShell,
        {
          maxWidth: Math.min(sectionMaxWidth, 380),
          minHeight: Math.max(420, windowHeight - 280),
        },
      ]}
    >
      {showDesktopStatusBanner ? (
        <TouchableOpacity
          style={styles.mobileStatusBanner}
          onPress={onOpenReconnect}
          activeOpacity={0.8}
        >
          <View style={styles.mobileStatusBannerIconWrap}>
            <WifiOff size={16} color="#fbbf24" strokeWidth={2.2} />
          </View>
          <View style={styles.mobileStatusBannerTextWrap}>
            <Text style={styles.mobileStatusBannerTitle}>{statusTitle}</Text>
            <Text style={styles.mobileStatusBannerBody}>{statusBody}</Text>
          </View>
          <ChevronRight size={16} color="#94a3b8" strokeWidth={2.2} />
        </TouchableOpacity>
      ) : null}

      <View style={styles.chatLandingTopSection}>
        <View style={styles.chatLandingTitleRow}>
          <TouchableOpacity
            style={[
              styles.chatLandingAgentSwitchButton,
              !canCycleAgents && styles.chatLandingAgentSwitchButtonDisabled,
            ]}
            onPress={onSelectPreviousAgent}
            activeOpacity={0.85}
            disabled={!canCycleAgents}
            accessibilityRole="button"
            accessibilityLabel="View previous agent"
            hitSlop={{ top: 8, right: 8, bottom: 8, left: 8 }}
          >
            <ChevronLeft size={15} color="#94a3b8" strokeWidth={2.2} />
          </TouchableOpacity>
          <View style={styles.chatLandingTitleTextWrap}>
            <Text style={[styles.chatLandingTitle, themeStyles.title]} numberOfLines={2}>
              {title}
            </Text>
          </View>
          <TouchableOpacity
            style={[
              styles.chatLandingAgentSwitchButton,
              !canCycleAgents && styles.chatLandingAgentSwitchButtonDisabled,
            ]}
            onPress={onSelectNextAgent}
            activeOpacity={0.85}
            disabled={!canCycleAgents}
            accessibilityRole="button"
            accessibilityLabel="View next agent"
            hitSlop={{ top: 8, right: 8, bottom: 8, left: 8 }}
          >
            <ChevronRight size={15} color="#94a3b8" strokeWidth={2.2} />
          </TouchableOpacity>
        </View>
        <Text style={[styles.chatLandingSubtitle, themeStyles.subtitle]}>{description}</Text>
      </View>

      <View style={styles.chatLandingBottomSection}>
        <MobileChatLandingComposer
          styles={styles}
          themeStyles={themeStyles}
          draft={draft}
          onDraftChange={onDraftChange}
          agentName={agentName}
          placeholderText={placeholderText}
          submitting={submitting}
          onOpenAttachments={onOpenAttachments}
          onOpenVoice={onOpenVoice}
          onSubmit={onSubmit}
          VoiceIconComponent={VoiceIconComponent}
        />

        {suggestionItems.length > 0 ? (
          <>
            <MobileChatLandingSuggestionRail
              items={suggestionItems}
              imageRequestHeaders={imageRequestHeaders}
              ignorePressUntilRef={ignorePressUntilRef}
              onInteractionStart={onRailInteractionStart}
              onInteractionEnd={onRailInteractionEnd}
              onNeedMoreItems={onNeedMoreItems}
            />
            {showSuggestionControls ? (
              <>
                <ChatLandingSuggestionControls
                  refreshing={refreshingSuggestions}
                  personalizationRunning={personalizationRunning}
                  personalizeDialogOpen={personalizeDialogOpen}
                  onOpenPersonalizeDialog={onOpenPersonalizeDialog}
                  onClosePersonalizeDialog={onClosePersonalizeDialog}
                  onShuffle={onShuffleSuggestions}
                  onPersonalize={onPersonalizeSuggestions}
                />
                {musicPreview ? (
                  <View style={styles.chatLandingMusicWidgetWrap}>
                    <MobileHomeMusicPlayer
                      preview={musicPreview}
                      playlist={musicPlaylist}
                      imageRequestHeaders={imageRequestHeaders}
                      compact
                    />
                  </View>
                ) : null}
              </>
            ) : null}
          </>
        ) : null}

        {hasPersistentComputerFooter ? (
          <View style={styles.homeSelectedComputerFooterContainer}>
            <View style={styles.homeSelectedComputerRow}>
              {currentComputerName ? (
                <View style={styles.homeSelectedComputerMeta}>
                  <Text style={styles.homeSelectedComputerLabel} numberOfLines={1}>
                    {t('mobileApp.computer.selected', { name: currentComputerName })}
                  </Text>
                </View>
              ) : null}
              {canSwitchComputers ? (
                <TouchableOpacity onPress={onSwitchComputers}>
                  <Text style={styles.homeSelectedComputerSwitchLink}>
                    {t('mobileApp.computer.tapToSwitch')}
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </View>
        ) : null}
      </View>
    </View>
  );
}
