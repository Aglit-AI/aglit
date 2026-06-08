import {
  CONNECTION_LOST,
  DESKTOP_UNREACHABLE,
  DEVICE_SETUP_REQUIRED,
} from '../../config/mobileRuntimeConfig';
import { useTypedTranslation } from '../../i18n';
import { useMobileDashboardPageStore } from '../../stores/mobile-dashboard-page-store';
import { mobileAppStyles as styles } from '../../styles/mobileAppStyles';
import { MobileHomeAgentsSection } from '../home/MobileHomeAgentsSection';
import { MobileHomeBuildSection } from '../home/MobileHomeBuildSection';
import { MobileHomeTasksSection } from '../home/MobileHomeTasksSection';
import { VoiceBarsIcon } from '../icons/VoiceBarsIcon';
import { MobileDesktopStatusBanner } from './MobileDesktopStatusBanner';

export function MobileHomePage() {
  const { t } = useTypedTranslation();
  const state = useMobileDashboardPageStore(store => store.pageState);
  if (!state) {
    return null;
  }

  const {
    sectionMaxWidth,
    chatLandingThemeStyles,
    homeTasks,
    homeTasksLoading,
    taskCardWidth,
    taskIconRequestHeaders,
    agentsSectionTitle,
    agentsLoading,
    agentsError,
    displayedAgents,
    agentPages,
    agentsPagerRef,
    agentPageWidth,
    agentCardWidth,
    handleAgentsPagerMomentumEnd,
    openTwoFactorDialogForDevice,
    openAgentChat,
    homeBuildShortcuts,
    buildCardSize,
    chatsError,
  } = state;

  const statusReason = agentsError ?? chatsError;
  const showDesktopStatusBanner =
    statusReason === CONNECTION_LOST ||
    statusReason === DEVICE_SETUP_REQUIRED ||
    statusReason === DESKTOP_UNREACHABLE;
  const statusTitle =
    statusReason === CONNECTION_LOST
      ? t('mobile.twoFactor.connectionLost')
      : t('mobile.twoFactor.desktopUnreachable');
  const statusBody =
    statusReason === CONNECTION_LOST
      ? t('mobile.connectionLostTapReconnect')
      : t('mobile.desktopUnavailableTapSetup');

  return (
    <>
      {showDesktopStatusBanner ? (
        <MobileDesktopStatusBanner
          styles={styles}
          title={statusTitle}
          body={statusBody}
          maxWidth={sectionMaxWidth}
          wrapInSection
          onPress={() => openTwoFactorDialogForDevice(null, { allowAnyDevice: true })}
        />
      ) : null}

      <MobileHomeTasksSection
        styles={styles}
        t={t}
        sectionMaxWidth={sectionMaxWidth}
        themeStyles={chatLandingThemeStyles}
        homeTasks={homeTasks}
        homeTasksLoading={homeTasksLoading}
        taskCardWidth={taskCardWidth}
        taskIconRequestHeaders={taskIconRequestHeaders}
      />

      <MobileHomeAgentsSection
        styles={styles}
        t={t}
        sectionMaxWidth={sectionMaxWidth}
        themeStyles={chatLandingThemeStyles}
        agentsSectionTitle={agentsSectionTitle}
        agentsLoading={agentsLoading}
        agentsError={agentsError}
        displayedAgents={displayedAgents}
        agentPages={agentPages}
        agentsPagerRef={agentsPagerRef}
        agentPageWidth={agentPageWidth}
        agentCardWidth={agentCardWidth}
        handleAgentsPagerMomentumEnd={handleAgentsPagerMomentumEnd}
        openTwoFactorDialogForDevice={openTwoFactorDialogForDevice}
        openAgentChat={openAgentChat}
        VoiceIconComponent={VoiceBarsIcon}
        CONNECTION_LOST={CONNECTION_LOST}
        DEVICE_SETUP_REQUIRED={DEVICE_SETUP_REQUIRED}
        DESKTOP_UNREACHABLE={DESKTOP_UNREACHABLE}
      />

      <MobileHomeBuildSection
        styles={styles}
        t={t}
        sectionMaxWidth={sectionMaxWidth}
        themeStyles={chatLandingThemeStyles}
        homeBuildShortcuts={homeBuildShortcuts}
        buildCardSize={buildCardSize}
      />
    </>
  );
}
