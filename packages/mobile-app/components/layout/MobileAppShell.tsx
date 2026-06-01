import type { ReactNode, RefObject } from 'react';
import { RefreshControl, ScrollView, Text, View } from 'react-native';

import { StatusBar } from 'expo-status-bar';
import { AlertTriangle } from 'lucide-react-native';

import { MobileAppBackground } from '../home/MobileAppBackground';
import { MobileTopBar } from '../home/MobileTopBar';

export function MobileAppShell(props: {
  hasSession: boolean;
  styles: any;
  backgroundSource: any;
  backgroundKey?: string;
  backgroundMediaType?: 'image' | 'video' | null;
  backgroundVideoUri?: string | null;
  backgroundLoading?: boolean;
  themeGradientColors?: readonly [string, string, string] | null;
  activeBackgroundDetails?: any;
  windowWidth: number;
  windowHeight: number;
  badgeTitle: string;
  badgeSubtitle: string;
  currentComputerName: string | null;
  currentComputerNameLoading: boolean;
  isRestoringSession: boolean;
  onOpenNav: () => void;
  onOpenWorkspacePicker: () => void;
  onOpenAccount: () => void;
  accountAccessibilityLabel: string;
  authError: string | null;
  mainScrollViewRef: RefObject<any>;
  mainScrollEnabled: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  topBarLogoSource: any;
  topBarLogoUsesWorkspaceIcon: boolean;
  topBarLogoUsesPersonalIcon: boolean;
  topBarSpacer: ReactNode;
  unauthenticatedContent: ReactNode;
  mainPageContent: ReactNode;
  dialogs: ReactNode;
}) {
  const {
    hasSession,
    styles,
    backgroundSource,
    backgroundKey,
    backgroundMediaType,
    backgroundVideoUri,
    backgroundLoading,
    themeGradientColors,
    activeBackgroundDetails,
    windowWidth,
    windowHeight,
    badgeTitle,
    badgeSubtitle,
    currentComputerName,
    currentComputerNameLoading,
    isRestoringSession,
    onOpenNav,
    onOpenWorkspacePicker,
    onOpenAccount,
    accountAccessibilityLabel,
    authError,
    mainScrollViewRef,
    mainScrollEnabled,
    refreshing,
    onRefresh,
    topBarLogoSource,
    topBarLogoUsesWorkspaceIcon,
    topBarLogoUsesPersonalIcon,
    topBarSpacer,
    unauthenticatedContent,
    mainPageContent,
    dialogs,
  } = props;

  const statusBarColor = '#020617';

  return (
    <>
      <StatusBar style="light" backgroundColor={statusBarColor} />
      <MobileAppBackground
        hasSession={hasSession}
        backgroundSource={backgroundSource}
        backgroundKey={backgroundKey}
        backgroundMediaType={backgroundMediaType}
        backgroundVideoUri={backgroundVideoUri}
        backgroundLoading={backgroundLoading}
        themeGradientColors={themeGradientColors}
        activeBackgroundDetails={activeBackgroundDetails}
        windowWidth={windowWidth}
        windowHeight={windowHeight}
      />

      <View style={styles.container}>
        {hasSession ? (
          <MobileTopBar
            styles={styles}
            badgeTitle={badgeTitle}
            badgeSubtitle={badgeSubtitle}
            currentComputerName={currentComputerName}
            currentComputerNameLoading={currentComputerNameLoading}
            logoSource={topBarLogoSource}
            logoUsesWorkspaceIcon={topBarLogoUsesWorkspaceIcon}
            logoUsesPersonalIcon={topBarLogoUsesPersonalIcon}
            isRestoringSession={isRestoringSession}
            onOpenNav={onOpenNav}
            onOpenWorkspacePicker={onOpenWorkspacePicker}
            onOpenAccount={onOpenAccount}
            accountAccessibilityLabel={accountAccessibilityLabel}
          />
        ) : (
          topBarSpacer
        )}

        {authError && hasSession ? (
          <View style={styles.sessionAlert}>
            <AlertTriangle size={18} color="#facc15" strokeWidth={2.2} />
            <Text style={styles.sessionAlertText}>{authError}</Text>
          </View>
        ) : null}

        <ScrollView
          ref={mainScrollViewRef}
          style={styles.mainScrollView}
          scrollEnabled={mainScrollEnabled}
          keyboardShouldPersistTaps="always"
          keyboardDismissMode="on-drag"
          contentContainerStyle={[
            styles.content,
            !hasSession ? styles.unauthenticatedContent : null,
          ]}
	          refreshControl={
	            hasSession ? (
	              <RefreshControl
	                refreshing={refreshing}
	                enabled={!isRestoringSession}
	                onRefresh={onRefresh}
	                tintColor={themeGradientColors?.[0] ?? '#38bdf8'}
	                colors={themeGradientColors ? [...themeGradientColors] : ['#38bdf8', '#2563eb']}
	                progressBackgroundColor="#020617"
	              />
	            ) : undefined
          }
        >
          {!hasSession ? unauthenticatedContent : null}
          {hasSession ? mainPageContent : null}
        </ScrollView>
      </View>

      {dialogs}
    </>
  );
}
