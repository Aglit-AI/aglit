import {
  ActivityIndicator,
  FlatList,
  Image,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

import type { SessionContext } from '@aglit-ai/types';
import {
  AlertTriangle,
  Bot,
  Home,
  MessageSquare,
  Monitor,
  Plus,
  Search,
  Terminal,
  User,
  WifiOff,
  X,
} from 'lucide-react-native';

import { MobileSlideOver } from '../layout/MobileSlideOver';

const pickRemoteAuthValue = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const getRemoteAuthInitiatorLabel = (
  remoteAuth: SessionContext['remoteAuth'] | null | undefined
): string | null => {
  if (!remoteAuth) {
    return null;
  }
  return pickRemoteAuthValue(remoteAuth.userEmail);
};

const formatRecentChatsError = (error: unknown, reasons: {
  connectionLostReason?: string | null;
  deviceSetupRequiredReason?: string | null;
  desktopUnreachableReason?: string | null;
}): string => {
  const rawError = typeof error === 'string' ? error.trim() : String(error ?? '').trim();
  const normalizedError = rawError.toLowerCase();
  if (
    normalizedError === 'aborted' ||
    normalizedError === 'aborterror' ||
    normalizedError.includes('request timed out')
  ) {
    return 'Recent chats did not finish loading. Tap to reconnect.';
  }
  if (rawError === reasons.connectionLostReason) {
    return 'Connection lost - tap to reconnect';
  }
  if (
    rawError === reasons.deviceSetupRequiredReason ||
    rawError === reasons.desktopUnreachableReason
  ) {
    return 'Desktop app unavailable - tap to set up Anywhere Access';
  }
  return rawError || 'Unable to load recent chats. Tap to reconnect.';
};

export function MobileNavigationDrawer(props: any) {
  const {
    visible,
    onClose,
    drawerWidth,
    styles,
    showSearchResults,
    chatsLoading,
    chatsError,
    chats,
    chatPreviewImageBySessionId,
    onEndReached,
    selectedMainSection,
    onSelectMainSection,
    onOpenComputer,
    onOpenTerminal,
    t,
    searchQuery,
    onSearchChange,
    onClearSearch,
    isSearching,
    isLoadingMoreChats,
    activeRemoteDeviceShared,
    remoteControlsDisabled,
    activeSessions,
    resolveConversationPreviewFramePath,
    resolveConversationPreviewParts,
    stripPastedTags,
    firstNonEmptyString,
    formatToolExecutionCount,
    resolveConversationToolExecutionCount,
    formatRelativeTime,
    previewDebug,
    onOpenConversationChat,
    searchResults,
    onOpenSearchResult,
    onReconnect,
    deviceSetupRequiredReason,
    desktopUnreachableReason,
    connectionLostReason,
  } = props;

  const renderHeader = () => (
    <View style={styles.drawerSection}>
      <View style={styles.drawerPrimaryNav}>
        <TouchableOpacity
          style={[
            styles.drawerPrimaryNavButton,
            selectedMainSection === 'chat' && styles.drawerPrimaryNavButtonActive,
          ]}
          onPress={() => onSelectMainSection('chat')}
          activeOpacity={0.85}
        >
          <Plus
            size={16}
            color={selectedMainSection === 'chat' ? '#e0f2fe' : '#94a3b8'}
            strokeWidth={2.2}
          />
          <Text
            style={[
              styles.drawerPrimaryNavLabel,
              selectedMainSection === 'chat' && styles.drawerPrimaryNavLabelActive,
            ]}
          >
            Chat
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[
            styles.drawerPrimaryNavButton,
            selectedMainSection === 'dashboard' && styles.drawerPrimaryNavButtonActive,
          ]}
          onPress={() => onSelectMainSection('dashboard')}
          activeOpacity={0.85}
        >
          <Home
            size={16}
            color={selectedMainSection === 'dashboard' ? '#e0f2fe' : '#94a3b8'}
            strokeWidth={2.2}
          />
          <Text
            style={[
              styles.drawerPrimaryNavLabel,
              selectedMainSection === 'dashboard' && styles.drawerPrimaryNavLabelActive,
            ]}
          >
            Dashboard
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[
            styles.drawerPrimaryNavButton,
            remoteControlsDisabled && styles.drawerPrimaryNavButtonDisabled,
          ]}
          onPress={onOpenComputer}
          disabled={remoteControlsDisabled}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel="Open desktop"
        >
          <Monitor
            size={16}
            color={remoteControlsDisabled ? '#64748b' : '#94a3b8'}
            strokeWidth={2.2}
          />
          <Text
            style={[
              styles.drawerPrimaryNavLabel,
              remoteControlsDisabled && styles.drawerPrimaryNavLabelDisabled,
            ]}
          >
            Desktop
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[
            styles.drawerPrimaryNavButton,
            remoteControlsDisabled && styles.drawerPrimaryNavButtonDisabled,
          ]}
          onPress={onOpenTerminal}
          disabled={remoteControlsDisabled}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel="Open terminal"
        >
          <Terminal
            size={16}
            color={remoteControlsDisabled ? '#64748b' : '#94a3b8'}
            strokeWidth={2.2}
          />
          <Text
            style={[
              styles.drawerPrimaryNavLabel,
              remoteControlsDisabled && styles.drawerPrimaryNavLabelDisabled,
            ]}
          >
            Terminal
          </Text>
        </TouchableOpacity>
      </View>
      <Text style={styles.drawerSectionHeading}>Recent Chats</Text>
      <View style={styles.searchContainer}>
        <View style={styles.searchInputWrapper}>
          <Search size={16} color="#64748b" style={styles.searchIcon} />
          <TextInput
            style={styles.searchInput}
            placeholder={t('webApp.searchConversations')}
            placeholderTextColor="#64748b"
            value={searchQuery}
            onChangeText={onSearchChange}
            returnKeyType="search"
            autoCapitalize="none"
            autoCorrect={false}
          />
          {searchQuery ? (
            <TouchableOpacity onPress={onClearSearch} style={styles.searchClearButton}>
              <X size={16} color="#64748b" />
            </TouchableOpacity>
          ) : null}
          {isSearching ? (
            <ActivityIndicator size="small" color="#64748b" style={styles.searchSpinner} />
          ) : null}
        </View>
      </View>
    </View>
  );

  return (
    <MobileSlideOver
      visible={visible}
      onClose={onClose}
      side="left"
      width={drawerWidth}
      panelBaseStyle={styles.slideOverPanelBase}
      scrimStyle={styles.slideOverScrim}
    >
      <View style={[styles.drawerContainer, { width: drawerWidth, maxWidth: drawerWidth }]}>
        <View style={styles.drawerHeader}>
          <Text style={styles.drawerTitle}>Menu</Text>
          <View style={styles.drawerHeaderActions}>
            <TouchableOpacity style={styles.menuCloseButton} onPress={onClose}>
              <X size={22} color="#94a3b8" strokeWidth={2.2} />
            </TouchableOpacity>
          </View>
        </View>
        {!showSearchResults && !chatsLoading && !chatsError && chats.length > 0 ? (
          <FlatList
            data={chats}
            extraData={chatPreviewImageBySessionId}
            keyExtractor={(item: any) => `${item.agentId}:${item.id}`}
            contentContainerStyle={styles.drawerContent}
            showsVerticalScrollIndicator={false}
            onEndReached={onEndReached}
            onEndReachedThreshold={0.3}
            ListHeaderComponent={renderHeader()}
            ListFooterComponent={
              isLoadingMoreChats ? (
                <View style={styles.infiniteScrollLoader}>
                  <ActivityIndicator size="small" color="#38bdf8" />
                </View>
              ) : null
            }
            renderItem={({ item: conversation }: { item: any }) => {
              const sseSession = activeSessions.get(conversation.id);
              const isPaused = conversation.status === 'paused' || sseSession?.hasPendingApproval;
              const isActive = conversation.status === 'active' || sseSession?.status === 'active';
              const previewFramePath = resolveConversationPreviewFramePath(conversation);
              const hasPreviewFrame = Boolean(previewFramePath);
              const previewImageDataUrl = chatPreviewImageBySessionId[conversation.id];
              const previewParts = resolveConversationPreviewParts(conversation);
              const hasPreviewText = Boolean(
                previewParts.latestMessage || previewParts.fallbackText
              );
              const assistantPreviewText = previewParts.latestMessage || previewParts.fallbackText;
              const initiatorLabel = activeRemoteDeviceShared
                ? getRemoteAuthInitiatorLabel(conversation.sessionContext?.remoteAuth)
                : null;
              const agentMetaLabel =
                stripPastedTags(
                  firstNonEmptyString(
                    conversation.agentName,
                    conversation.agentId,
                    t('mobileApp.preview.assistant')
                  ) ?? t('mobileApp.preview.assistant')
                ) || t('mobileApp.preview.assistant');
              const toolExecutionCountLabel = formatToolExecutionCount(
                resolveConversationToolExecutionCount(conversation)
              );
              return (
                <TouchableOpacity
                  style={styles.menuItem}
                  onPress={() => onOpenConversationChat(conversation)}
                >
                  <View style={styles.menuItemContent}>
                    <View style={styles.menuItemTitleRow}>
                      <View style={styles.menuItemTitleIcon}>
                        {isPaused ? (
                          <AlertTriangle size={14} color="#fbbf24" strokeWidth={2.2} />
                        ) : isActive ? (
                          <View style={styles.activeIndicator}>
                            <View style={[styles.activeDot, styles.activeDot1]} />
                            <View style={[styles.activeDot, styles.activeDot2]} />
                            <View style={[styles.activeDot, styles.activeDot3]} />
                          </View>
                        ) : (
                          <MessageSquare size={14} color="#38bdf8" strokeWidth={2.2} />
                        )}
                      </View>
                      <Text style={styles.menuItemTitle} numberOfLines={1}>
                        {conversation.title ||
                          conversation.agentName ||
                          t('webApp.sidebar.untitled')}
                      </Text>
                    </View>
                    <View style={styles.menuItemMetaRow}>
                      <Text style={styles.menuItemMeta}>
                        {formatRelativeTime(conversation.lastActivity)} • {toolExecutionCountLabel}{' '}
                        • {agentMetaLabel}
                      </Text>
                      {isPaused ? (
                        <Text style={styles.pendingLabel}>
                          {t('webApp.sidebar.pendingApproval')}
                        </Text>
                      ) : null}
                      {isActive && !isPaused ? (
                        <Text style={styles.runningLabel}>{t('webApp.sidebar.running')}</Text>
                      ) : null}
                    </View>
                    {hasPreviewText || initiatorLabel ? (
                      <View style={styles.menuItemPreviewTextGroup}>
                        {initiatorLabel ? (
                          <View style={styles.menuItemPreviewLine}>
                            <User
                              size={11}
                              color="#94a3b8"
                              strokeWidth={2.1}
                              style={styles.menuItemPreviewLineIcon}
                            />
                            <Text style={styles.menuItemPreviewUserText} numberOfLines={1}>
                              {initiatorLabel}
                            </Text>
                          </View>
                        ) : null}
                        {assistantPreviewText ? (
                          <View style={styles.menuItemPreviewLine}>
                            <Bot
                              size={11}
                              color="#7dd3fc"
                              strokeWidth={2.1}
                              style={styles.menuItemPreviewLineIcon}
                            />
                            <Text
                              style={[
                                styles.menuItemPreviewAssistantText,
                                previewParts.latestIsReasoning
                                  ? styles.menuItemSubtitleItalic
                                  : undefined,
                              ]}
                              numberOfLines={1}
                            >
                              {stripPastedTags(assistantPreviewText)}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                    ) : null}
                  </View>
                  {hasPreviewFrame ? (
                    <View style={styles.menuItemPreview}>
                      {previewImageDataUrl ? (
                        <Image
                          source={{ uri: previewImageDataUrl }}
                          style={styles.menuItemPreviewImage}
                          resizeMode="cover"
                          onLoadStart={() => {
                            previewDebug('image load start', {
                              sessionId: conversation.id,
                              dataUrlLength: previewImageDataUrl.length,
                            });
                          }}
                          onLoad={() => {
                            previewDebug('image load success', { sessionId: conversation.id });
                          }}
                          onError={(event: any) => {
                            console.warn('[preview] image load error', {
                              sessionId: conversation.id,
                              error: event.nativeEvent.error,
                              dataUrlLength: previewImageDataUrl.length,
                            });
                          }}
                        />
                      ) : (
                        <View style={styles.menuItemPreviewFallback}>
                          <MessageSquare size={14} color="#64748b" strokeWidth={2} />
                        </View>
                      )}
                    </View>
                  ) : null}
                </TouchableOpacity>
              );
            }}
          />
        ) : (
          <ScrollView
            contentContainerStyle={styles.drawerContent}
            showsVerticalScrollIndicator={false}
          >
            {renderHeader()}
            {showSearchResults ? (
              searchResults.length > 0 ? (
                <View style={styles.menuItems}>
                  <Text style={styles.searchResultsLabel}>
                    {t('webApp.sidebar.searchResultsCount', {
                      count: searchResults.length,
                      query: searchQuery,
                    })}
                  </Text>
                  {searchResults.map((result: any) => (
                    <TouchableOpacity
                      key={`search-${result.sessionId}`}
                      style={styles.menuItem}
                      onPress={() => onOpenSearchResult(result)}
                    >
                      <View style={styles.menuItemIcon}>
                        <Search size={18} color="#38bdf8" strokeWidth={2.2} />
                      </View>
                      <View style={styles.menuItemContent}>
                        <Text style={styles.menuItemTitle}>{result.title}</Text>
                        <Text style={styles.menuItemSubtitle} numberOfLines={2}>
                          {stripPastedTags(String(result.snippet || '').replace(/<\/?mark>/g, ''))}
                        </Text>
                        <View style={styles.menuItemMetaRow}>
                          <Text style={styles.menuItemMeta}>
                            {result.agentId} • {formatRelativeTime(result.lastActivity)}
                          </Text>
                        </View>
                      </View>
                    </TouchableOpacity>
                  ))}
                </View>
              ) : !isSearching ? (
                <View style={styles.menuEmpty}>
                  <Search size={24} color="#64748b" />
                  <Text style={styles.menuEmptyTitle}>{t('common.empty.noResults')}</Text>
                  <Text style={styles.menuEmptyBody}>No conversations match "{searchQuery}"</Text>
                </View>
              ) : null
            ) : chatsLoading ? (
              <View style={styles.menuLoader}>
                <ActivityIndicator size="small" color="#38bdf8" />
                <Text style={styles.menuLoaderLabel}>{t('mobile.loadingChats')}</Text>
              </View>
            ) : chatsError ? (
              <TouchableOpacity style={styles.menuError} onPress={onReconnect} activeOpacity={0.7}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <WifiOff size={16} color="#94a3b8" strokeWidth={2.2} />
                  <Text style={[styles.menuErrorText, { color: '#94a3b8' }]}>
                    {formatRecentChatsError(chatsError, {
                      connectionLostReason,
                      deviceSetupRequiredReason,
                      desktopUnreachableReason,
                    })}
                  </Text>
                </View>
              </TouchableOpacity>
            ) : (
              <View style={styles.menuEmpty}>
                <Text style={styles.menuEmptyTitle}>{t('mobile.noConversationsYet')}</Text>
                <Text style={styles.menuEmptyBody}>{t('mobile.startConversation')}</Text>
              </View>
            )}
          </ScrollView>
        )}
      </View>
    </MobileSlideOver>
  );
}
