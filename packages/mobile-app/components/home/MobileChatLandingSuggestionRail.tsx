import type { MutableRefObject } from 'react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ImageSourcePropType,
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollView as ScrollViewType,
} from 'react-native';
import {
  ActivityIndicator,
  Image,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  TouchableWithoutFeedback,
  View,
} from 'react-native';

import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { LinearGradient } from 'expo-linear-gradient';
import { ChevronRight, Music4, Newspaper, Pause, Play, Sparkles } from 'lucide-react-native';
import { MobileAppModal } from '../common/MobileAppModal';

import {
  buildProtectedAssetAudioSource,
  buildProtectedAssetImageSource,
} from '../../lib/mobilePreviewHelpers';
import { useMobileTaskRunnerStore } from '../../stores/mobile-task-runner-store';
import {
  type MobileChatLandingMusicPreview,
  type MobileChatLandingSuggestionItem,
  createSuggestionWaveformBars,
} from './chatLandingSuggestions';

const CARD_WIDTH = 232;
const CARD_HEIGHT = 60;
const TALL_CARD_WIDTH = 224;
const TALL_CARD_HEIGHT = 88;
const CARD_GAP = 10;

const buildImageSource = (
  uri?: string | null,
  imageRequestHeaders?: Record<string, string>
): ImageSourcePropType | undefined =>
  buildProtectedAssetImageSource(uri, imageRequestHeaders);

const buildAudioSource = (
  uri?: string | null,
  requestHeaders?: Record<string, string>
): string | { uri: string; headers: Record<string, string> } | null =>
  buildProtectedAssetAudioSource(uri, requestHeaders);

const formatTime = (seconds: number): string => {
  const safeSeconds = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const minutes = Math.floor(safeSeconds / 60);
  const remainder = safeSeconds % 60;
  return `${minutes}:${remainder.toString().padStart(2, '0')}`;
};

const getSuggestionWidth = (item: MobileChatLandingSuggestionItem): number => {
  const isCompact = item.compact === true || item.variant === 'compact';
  if (item.variant === 'music-wave' || item.variant === 'news-tile' || isCompact) {
    return CARD_WIDTH;
  }
  return TALL_CARD_WIDTH;
};

const computeVisibleImageWindow = (
  items: readonly MobileChatLandingSuggestionItem[],
  scrollOffset: number,
  viewportWidth: number,
  overscanPx = CARD_WIDTH * 2
): { start: number; end: number } => {
  if (items.length === 0) {
    return { start: 0, end: 0 };
  }

  const viewStart = Math.max(0, scrollOffset - overscanPx);
  const viewEnd = Math.max(viewStart, scrollOffset + viewportWidth + overscanPx);
  let cursor = 0;
  let start = 0;
  let end = items.length - 1;

  for (let index = 0; index < items.length; index += 1) {
    const itemWidth = getSuggestionWidth(items[index]!) + (index < items.length - 1 ? CARD_GAP : 0);
    const itemStart = cursor;
    const itemEnd = cursor + itemWidth;

    if (itemEnd >= viewStart) {
      start = index;
      break;
    }
    cursor = itemEnd;
  }

  cursor = 0;
  for (let index = 0; index < items.length; index += 1) {
    const itemWidth = getSuggestionWidth(items[index]!) + (index < items.length - 1 ? CARD_GAP : 0);
    const itemEnd = cursor + itemWidth;
    if (cursor <= viewEnd) {
      end = index;
    } else {
      break;
    }
    cursor = itemEnd;
  }

  return { start, end: Math.max(start, end) };
};

const MobileMusicPreviewSheet = ({
  preview,
  visible,
  onClose,
  imageRequestHeaders,
}: {
  preview: MobileChatLandingMusicPreview | null;
  visible: boolean;
  onClose: () => void;
  imageRequestHeaders?: Record<string, string>;
}) => {
  useEffect(() => {
    void setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: false,
      interruptionMode: 'mixWithOthers',
    }).catch(error => {
      console.warn('[mobile chat landing] Failed to set audio mode', error);
    });
  }, []);

  const artworkSource = buildImageSource(preview?.albumArtUrl, imageRequestHeaders);
  const hasAudioSource = typeof preview?.audioUrl === 'string' && preview.audioUrl.trim().length > 0;

  return (
    <MobileAppModal transparent animationType="fade" visible={visible} onRequestClose={onClose}>
      <TouchableWithoutFeedback onPress={onClose}>
        <View style={styles.previewOverlay}>
          <TouchableWithoutFeedback>
            <View style={styles.previewSheet}>
              <View style={styles.previewHeader}>
                <View style={styles.previewHeaderText}>
                  <Text style={styles.previewEyebrow}>Custom music</Text>
                  <Text style={styles.previewTitle} numberOfLines={2}>
                    {preview?.title ?? 'Audio preview'}
                  </Text>
                  {preview?.artist ? (
                    <Text style={styles.previewSubtitle} numberOfLines={1}>
                      {preview.artist}
                    </Text>
                  ) : null}
                </View>
                <TouchableOpacity
                  style={styles.previewCloseButton}
                  onPress={onClose}
                  activeOpacity={0.85}
                >
                  <Text style={styles.previewCloseButtonText}>Close</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.previewBody}>
                <View style={styles.previewArtworkFrame}>
                  {artworkSource ? (
                    <Image
                      source={artworkSource}
                      style={styles.previewArtwork}
                      resizeMode="cover"
                    />
                  ) : (
                    <View style={styles.previewArtworkFallback}>
                      <Music4 size={26} color="#cffafe" strokeWidth={2.1} />
                    </View>
                  )}
                </View>

                {hasAudioSource ? (
                  <MobileMusicPreviewSheetControls
                    audioUrl={preview!.audioUrl!}
                    visible={visible}
                    imageRequestHeaders={imageRequestHeaders}
                  />
                ) : null}

                {preview?.prompt ? (
                  <View style={styles.previewPromptCard}>
                    <Text style={styles.previewPromptLabel}>Prompt</Text>
                    <Text style={styles.previewPromptText}>{preview.prompt}</Text>
                  </View>
                ) : null}
              </View>
            </View>
          </TouchableWithoutFeedback>
        </View>
      </TouchableWithoutFeedback>
    </MobileAppModal>
  );
};

const MobileMusicPreviewSheetControls = ({
  audioUrl,
  visible,
  imageRequestHeaders,
}: {
  audioUrl: string;
  visible: boolean;
  imageRequestHeaders?: Record<string, string>;
}) => {
  const audioSource = useMemo(
    () => (visible ? buildAudioSource(audioUrl, imageRequestHeaders) : null),
    [audioUrl, imageRequestHeaders, visible]
  );
  const player = useAudioPlayer(audioSource, {
    updateInterval: 250,
    downloadFirst: true,
    keepAudioSessionActive: false,
  });
  const status = useAudioPlayerStatus(player);

  useEffect(() => {
    if (!visible) {
      player.pause();
      return;
    }

    let cancelled = false;
    const startPlayback = async () => {
      try {
        await player.seekTo(0);
      } catch {
        // Ignore seek failures for sources that are still loading.
      }
      if (!cancelled) {
        player.play();
      }
    };

    void startPlayback();

    return () => {
      cancelled = true;
      player.pause();
    };
  }, [player, visible]);

  const progressRatio =
    status.duration > 0 ? Math.min(Math.max(status.currentTime / status.duration, 0), 1) : 0;

  return (
    <View style={styles.previewControlsRow}>
      <TouchableOpacity
        style={styles.previewPlayButton}
        onPress={() => {
          if (status.playing) {
            player.pause();
            return;
          }
          player.play();
        }}
        activeOpacity={0.88}
      >
        {status.isBuffering ? (
          <ActivityIndicator size="small" color="#f8fafc" />
        ) : status.playing ? (
          <Pause size={18} color="#f8fafc" strokeWidth={2.4} />
        ) : (
          <Play size={18} color="#f8fafc" strokeWidth={2.4} />
        )}
      </TouchableOpacity>

      <View style={styles.previewProgressColumn}>
        <View style={styles.previewProgressTrack}>
          <View
            style={[
              styles.previewProgressFill,
              { width: `${Math.max(4, progressRatio * 100)}%` },
            ]}
          />
        </View>
        <View style={styles.previewTimeRow}>
          <Text style={styles.previewTimeLabel}>{formatTime(status.currentTime)}</Text>
          <Text style={styles.previewTimeLabel}>{formatTime(status.duration)}</Text>
        </View>
      </View>
    </View>
  );
};

const MobileChatLandingSuggestionCard = ({
  item,
  onPress,
  loadImages,
  imageRequestHeaders,
}: {
  item: MobileChatLandingSuggestionItem;
  onPress: () => void;
  loadImages: boolean;
  imageRequestHeaders?: Record<string, string>;
}) => {
  const Icon = item.icon;
  const badgeImageUrl = item.thumbUrl ?? item.imageUrl;
  const backgroundImageUrl = item.backgroundImageUrl ?? item.imageUrl;
  const hasImage = typeof backgroundImageUrl === 'string' && backgroundImageUrl.trim().length > 0;
  const [badgeImageFailed, setBadgeImageFailed] = useState(false);
  const [backgroundImageFailed, setBackgroundImageFailed] = useState(false);
  const badgeImageSource = loadImages && !badgeImageFailed
    ? buildImageSource(badgeImageUrl, imageRequestHeaders)
    : undefined;
  const backgroundImageSource = loadImages && !backgroundImageFailed
    ? buildImageSource(backgroundImageUrl, imageRequestHeaders)
    : undefined;
  const shouldCenterContent = item.centerContent === true;
  const isCompact = item.compact === true || item.variant === 'compact';
  const isItalicTitle = item.italicTitle === true;
  const isSimpleCenteredCard =
    shouldCenterContent && !hasImage && !item.eyebrow && !item.description && !item.actionLabel;
  const badge = item.isPersonalized ? (
    <View style={styles.personalizedBadge}>
      <Sparkles size={10} color="#bae6fd" strokeWidth={2.3} />
    </View>
  ) : null;
  const glassOverlays = (
    <>
      <View style={styles.glassInnerBorder} />
      <LinearGradient
        colors={['rgba(255,255,255,0.24)', 'rgba(255,255,255,0.08)', 'rgba(255,255,255,0.01)']}
        locations={[0, 0.24, 1]}
        start={{ x: 0.05, y: 0 }}
        end={{ x: 0.95, y: 1 }}
        style={styles.glassHighlight}
      />
      <LinearGradient
        colors={['rgba(186,230,253,0.14)', 'rgba(125,211,252,0.03)', 'rgba(2,6,23,0)']}
        locations={[0, 0.42, 1]}
        start={{ x: 0, y: 0.12 }}
        end={{ x: 1, y: 0.88 }}
        style={styles.glassTint}
      />
      <View style={styles.glassTopSheen} />
      <View style={styles.glassGlowTopLeft} />
      <View style={styles.glassGlowCenterLeft} />
      <View style={styles.glassGlowBottomRight} />
    </>
  );

  useEffect(() => {
    setBadgeImageFailed(false);
  }, [badgeImageUrl]);

  useEffect(() => {
    setBackgroundImageFailed(false);
  }, [backgroundImageUrl]);

  if (item.variant === 'image-pill') {
    return (
      <TouchableOpacity style={styles.cardButton} onPress={onPress} activeOpacity={0.88}>
        <View style={[styles.cardFrame, styles.imageCard]}>
          {backgroundImageSource ? (
            <Image
              source={backgroundImageSource}
              style={styles.imageCardBackdrop}
              resizeMode="cover"
              onError={() => setBackgroundImageFailed(true)}
            />
          ) : null}
          <LinearGradient
            colors={['rgba(2,6,23,0.34)', 'rgba(2,6,23,0.10)', 'rgba(2,6,23,0.38)']}
            locations={[0, 0.5, 1]}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={StyleSheet.absoluteFillObject}
          />
          {glassOverlays}
          {badge}
          <View style={styles.imageCardInner}>
            <View style={styles.imageThumbFrame}>
              {badgeImageSource ? (
                <Image
                  source={badgeImageSource}
                  style={styles.imageThumb}
                  resizeMode="cover"
                  onError={() => setBadgeImageFailed(true)}
                />
              ) : (
                <View style={styles.imageThumbFallback}>
                  <Sparkles size={14} color="#e0f2fe" strokeWidth={2.2} />
                </View>
              )}
            </View>
            <View style={styles.imageTextWrap}>
              <Text style={styles.imageCardTitle} numberOfLines={2}>
                {item.title}
              </Text>
            </View>
          </View>
        </View>
      </TouchableOpacity>
    );
  }

  if (item.variant === 'music-wave') {
    const waveformBars =
      Array.isArray(item.waveformBars) && item.waveformBars.length > 0
        ? item.waveformBars
        : createSuggestionWaveformBars(item.title);
    return (
      <TouchableOpacity style={styles.cardButton} onPress={onPress} activeOpacity={0.88}>
        <View style={[styles.cardFrame, styles.musicCard]}>
          <LinearGradient
            colors={['rgba(2,6,23,0.94)', 'rgba(15,23,42,0.92)']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={StyleSheet.absoluteFillObject}
          />
          {glassOverlays}
          <View style={styles.waveRow}>
            {waveformBars.map((level, index) => (
              <View
                key={`${item.id}-wave-${index}`}
                style={[
                  styles.waveBar,
                  {
                    height: Math.round(12 + level * 24),
                    opacity: 0.55 + level * 0.35,
                  },
                ]}
              />
            ))}
          </View>
          <LinearGradient
            colors={['rgba(2,6,23,0.92)', 'rgba(2,6,23,0.46)', 'rgba(2,6,23,0.92)']}
            locations={[0, 0.5, 1]}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={styles.waveMask}
          />
          {badge}
          <View style={styles.compactCardContent}>
            <View style={[styles.iconTile, styles.musicIconTile]}>
              {badgeImageSource ? (
                <Image
                  source={badgeImageSource}
                  style={styles.tileImage}
                  resizeMode="cover"
                  onError={() => setBadgeImageFailed(true)}
                />
              ) : (
                <Music4 size={14} color="#cffafe" strokeWidth={2.2} />
              )}
            </View>
            <View style={styles.compactTextWrap}>
              <Text style={styles.compactTitle} numberOfLines={2}>
                {item.title}
              </Text>
            </View>
          </View>
        </View>
      </TouchableOpacity>
    );
  }

  if (item.variant === 'news-tile') {
    return (
      <TouchableOpacity style={styles.cardButton} onPress={onPress} activeOpacity={0.88}>
        <View style={[styles.cardFrame, styles.newsCard]}>
          <LinearGradient
            colors={['rgba(15,23,42,0.96)', 'rgba(30,41,59,0.94)']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={StyleSheet.absoluteFillObject}
          />
          {glassOverlays}
          <View style={styles.newsGlowTop} />
          <View style={styles.newsGlowBottom} />
          {badge}
          <View style={styles.compactCardContent}>
            <View style={[styles.iconTile, styles.newsIconTile]}>
              {badgeImageSource ? (
                <Image
                  source={badgeImageSource}
                  style={styles.tileImage}
                  resizeMode="cover"
                  onError={() => setBadgeImageFailed(true)}
                />
              ) : Icon ? (
                <Icon size={14} color="#bae6fd" strokeWidth={2.2} />
              ) : (
                <Newspaper size={14} color="#bae6fd" strokeWidth={2.2} />
              )}
            </View>
            <View style={styles.compactTextWrap}>
              <Text style={styles.compactTitle} numberOfLines={2}>
                {item.title}
              </Text>
            </View>
          </View>
        </View>
      </TouchableOpacity>
    );
  }

  if (isCompact) {
    return (
      <TouchableOpacity style={styles.cardButton} onPress={onPress} activeOpacity={0.88}>
        <View style={[styles.cardFrame, styles.compactCard]}>
          <LinearGradient
            colors={['rgba(15,23,42,0.9)', 'rgba(15,23,42,0.94)']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={StyleSheet.absoluteFillObject}
          />
          {glassOverlays}
          {badge}
          <View style={styles.compactCardContent}>
            <View style={[styles.iconTile, badgeImageUrl ? styles.iconTileImageOnly : null]}>
              {badgeImageSource ? (
                <Image
                  source={badgeImageSource}
                  style={styles.tileImage}
                  resizeMode="contain"
                  onError={() => setBadgeImageFailed(true)}
                />
              ) : Icon ? (
                <Icon size={14} color="#bae6fd" strokeWidth={2.2} />
              ) : null}
            </View>
            <View style={styles.compactTextWrap}>
              <Text style={styles.compactTitle} numberOfLines={2}>
                {item.title}
              </Text>
            </View>
          </View>
        </View>
      </TouchableOpacity>
    );
  }

  if (isSimpleCenteredCard) {
    return (
      <TouchableOpacity style={styles.tallCardButton} onPress={onPress} activeOpacity={0.88}>
        <View style={[styles.tallCardFrame, styles.defaultCard, styles.centeredCard]}>
          {glassOverlays}
          {Icon ? <Icon size={14} color="#cbd5e1" strokeWidth={2.2} /> : null}
          <Text
            style={[
              styles.defaultTitle,
              styles.defaultTitleCentered,
              isItalicTitle ? styles.italicTitle : null,
            ]}
            numberOfLines={2}
          >
            {item.title}
          </Text>
        </View>
      </TouchableOpacity>
    );
  }

  return (
    <TouchableOpacity style={styles.tallCardButton} onPress={onPress} activeOpacity={0.88}>
      <View style={[styles.tallCardFrame, styles.defaultCard]}>
        {backgroundImageSource ? (
          <>
            <Image
              source={backgroundImageSource}
              style={styles.defaultCardImage}
              resizeMode="cover"
              onError={() => setBackgroundImageFailed(true)}
            />
            <LinearGradient
              colors={['rgba(2,6,23,0.22)', 'rgba(2,6,23,0.88)']}
              locations={[0, 1]}
              start={{ x: 0.5, y: 0 }}
              end={{ x: 0.5, y: 1 }}
              style={StyleSheet.absoluteFillObject}
            />
          </>
        ) : (
          <LinearGradient
            colors={['rgba(15,23,42,0.9)', 'rgba(15,23,42,0.98)']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={StyleSheet.absoluteFillObject}
          />
        )}
        {glassOverlays}
        {badge}
        <View
          style={[
            styles.defaultContent,
            hasImage || shouldCenterContent ? styles.defaultContentCentered : null,
          ]}
        >
          {item.eyebrow ? (
            <View style={styles.eyebrowRow}>
              {Icon ? (
                <Icon size={10} color={hasImage ? '#f8fafc' : '#cbd5e1'} strokeWidth={2.2} />
              ) : null}
              <Text style={styles.eyebrowText} numberOfLines={1}>
                {item.eyebrow}
              </Text>
            </View>
          ) : (
            <View
              style={[
                styles.leadingRow,
                hasImage || shouldCenterContent ? styles.leadingRowCentered : null,
              ]}
            >
              {Icon ? (
                <Icon size={14} color={hasImage ? '#f8fafc' : '#cbd5e1'} strokeWidth={2.2} />
              ) : null}
              <Text
                style={[
                  styles.defaultTitle,
                  hasImage || shouldCenterContent ? styles.defaultTitleCentered : null,
                  isItalicTitle ? styles.italicTitle : null,
                  hasImage ? styles.defaultTitleOnImage : null,
                ]}
                numberOfLines={2}
              >
                {item.title}
              </Text>
            </View>
          )}
          {item.eyebrow ? (
            <Text
              style={[
                styles.defaultTitle,
                isItalicTitle ? styles.italicTitle : null,
                hasImage ? styles.defaultTitleOnImage : null,
              ]}
              numberOfLines={3}
            >
              {item.title}
            </Text>
          ) : null}
          {item.actionLabel ? (
            <View
              style={[
                styles.actionPill,
                hasImage || shouldCenterContent ? styles.actionPillCentered : null,
              ]}
            >
              <Text style={styles.actionText}>{item.actionLabel}</Text>
              <ChevronRight size={12} color="#bae6fd" strokeWidth={2.2} />
            </View>
          ) : null}
        </View>
      </View>
    </TouchableOpacity>
  );
};

export const MobileChatLandingSuggestionRail = ({
  items,
  ignorePressUntilRef,
  onInteractionStart,
  onInteractionEnd,
  onNeedMoreItems,
  imageRequestHeaders,
}: {
  items: MobileChatLandingSuggestionItem[];
  ignorePressUntilRef: MutableRefObject<number>;
  onInteractionStart: () => void;
  onInteractionEnd: () => void;
  onNeedMoreItems?: () => void;
  imageRequestHeaders?: Record<string, string>;
}) => {
  const scrollRef = useRef<ScrollViewType | null>(null);
  const isUserInteractingRef = useRef(false);
  const offsetRef = useRef(0);
  const contentWidthRef = useRef(0);
  const viewportWidthRef = useRef(0);
  const previousVisibleItemIdsRef = useRef<string[]>([]);
  const requestMoreItemsReadyRef = useRef(true);
  const lastFrameTimestampRef = useRef(0);
  const [selectedMusicPreview, setSelectedMusicPreview] =
    useState<MobileChatLandingMusicPreview | null>(null);
  const [visibleImageWindow, setVisibleImageWindow] = useState({ start: 0, end: 3 });

  const visibleItems = useMemo(() => items.filter(item => item.title.trim().length > 0), [items]);

  const contentWidth = useMemo(
    () =>
      visibleItems.reduce(
        (total, item, index) =>
          total + getSuggestionWidth(item) + (index < visibleItems.length - 1 ? CARD_GAP : 0),
        0
      ),
    [visibleItems]
  );

  useEffect(() => {
    contentWidthRef.current = contentWidth;
  }, [contentWidth]);

  useEffect(() => {
    const nextIds = visibleItems.map(item => item.id);
    const previousIds = previousVisibleItemIdsRef.current;
    const isAppendOnlyUpdate =
      previousIds.length > 0 &&
      nextIds.length >= previousIds.length &&
      previousIds.every((id, index) => nextIds[index] === id);
    previousVisibleItemIdsRef.current = nextIds;

    if (isAppendOnlyUpdate) {
      return;
    }
    offsetRef.current = 0;
    lastFrameTimestampRef.current = 0;
    requestMoreItemsReadyRef.current = true;
    scrollRef.current?.scrollTo({ x: 0, animated: false });
    setVisibleImageWindow({
      start: 0,
      end: Math.min(visibleItems.length - 1, 3),
    });
  }, [visibleItems]);

  const updateVisibleImageWindow = useCallback(
    (scrollOffset: number, viewportWidth: number) => {
      if (viewportWidth <= 0) {
        return;
      }
      const nextWindow = computeVisibleImageWindow(visibleItems, scrollOffset, viewportWidth);
      setVisibleImageWindow(current =>
        current.start === nextWindow.start && current.end === nextWindow.end ? current : nextWindow
      );
    },
    [visibleItems]
  );

  const maybeRequestMoreItems = (scrollOffset: number) => {
    if (typeof onNeedMoreItems !== 'function') {
      return;
    }
    const maxOffset = Math.max(0, contentWidthRef.current - viewportWidthRef.current);
    if (maxOffset <= 0) {
      return;
    }
    const thresholdPx = Math.max(140, Math.min(260, viewportWidthRef.current * 0.5));
    if (scrollOffset >= maxOffset - thresholdPx) {
      if (requestMoreItemsReadyRef.current) {
        requestMoreItemsReadyRef.current = false;
        onNeedMoreItems();
      }
      return;
    }
    if (scrollOffset < maxOffset - thresholdPx * 1.5) {
      requestMoreItemsReadyRef.current = true;
    }
  };

  if (visibleItems.length === 0) {
    return null;
  }

  return (
    <>
      <View
        onLayout={(event: LayoutChangeEvent) => {
          viewportWidthRef.current = event.nativeEvent.layout.width;
          updateVisibleImageWindow(offsetRef.current, viewportWidthRef.current);
          maybeRequestMoreItems(offsetRef.current);
        }}
      >
        <ScrollView
          ref={scrollRef}
          horizontal
          style={styles.scrollView}
          contentContainerStyle={styles.row}
          showsHorizontalScrollIndicator={false}
          nestedScrollEnabled
          scrollEventThrottle={16}
          onScroll={(event: NativeSyntheticEvent<NativeScrollEvent>) => {
            const nextOffset = event.nativeEvent.contentOffset.x;
            offsetRef.current = nextOffset;
            updateVisibleImageWindow(nextOffset, viewportWidthRef.current);
            maybeRequestMoreItems(nextOffset);
          }}
          onScrollBeginDrag={() => {
            isUserInteractingRef.current = true;
            onInteractionStart();
          }}
          onScrollEndDrag={() => {
            isUserInteractingRef.current = false;
            onInteractionEnd();
          }}
          onMomentumScrollEnd={() => {
            isUserInteractingRef.current = false;
            onInteractionEnd();
          }}
          onContentSizeChange={width => {
            contentWidthRef.current = width;
            updateVisibleImageWindow(offsetRef.current, viewportWidthRef.current);
            maybeRequestMoreItems(offsetRef.current);
          }}
        >
          {visibleItems.map((item, index) => (
            <MobileChatLandingSuggestionCard
              key={item.id}
              item={item}
              loadImages={index >= visibleImageWindow.start && index <= visibleImageWindow.end}
              imageRequestHeaders={imageRequestHeaders}
              onPress={() => {
                if (isUserInteractingRef.current || Date.now() < ignorePressUntilRef.current) {
                  console.log('[mobile chat landing] ignored suggestion press', {
                    id: item.id,
                    title: item.title,
                    reason: isUserInteractingRef.current ? 'user-interacting' : 'suppressed-until',
                    ignoreUntil: ignorePressUntilRef.current,
                  });
                  return;
                }
                console.log('[mobile chat landing] suggestion pressed', {
                  id: item.id,
                  title: item.title,
                  hasMusicPreview: Boolean(item.musicPreview),
                });
                onInteractionEnd();
                if (item.musicPreview) {
                  setSelectedMusicPreview(item.musicPreview);
                  return;
                }
                if (item.id.startsWith('task-')) {
                  const runTask = useMobileTaskRunnerStore.getState().runTask as
                    | ((task: { id: string; title?: string }) => Promise<void>)
                    | null;
                  if (runTask) {
                    const taskId = item.id.slice('task-'.length);
                    console.log('[mobile chat landing] launching task directly from rail', {
                      itemId: item.id,
                      taskId,
                      title: item.title,
                    });
                    void runTask({ id: taskId, title: item.title }).catch(error => {
                      console.error('[mobile chat landing] direct rail task launch failed', {
                        itemId: item.id,
                        taskId,
                        error: error instanceof Error ? error.message : String(error),
                      });
                    });
                    return;
                  }
                  console.warn('[mobile chat landing] missing task runner for task card press', {
                    itemId: item.id,
                    title: item.title,
                  });
                }
                item.onPress();
              }}
            />
          ))}
        </ScrollView>
      </View>

      <MobileMusicPreviewSheet
        preview={selectedMusicPreview}
        visible={selectedMusicPreview !== null}
        imageRequestHeaders={imageRequestHeaders}
        onClose={() => setSelectedMusicPreview(null)}
      />
    </>
  );
};

const styles = StyleSheet.create({
  scrollView: {
    overflow: 'visible',
  },
  row: {
    gap: CARD_GAP,
    paddingHorizontal: 2,
    paddingVertical: 4,
  },
  cardButton: {
    width: CARD_WIDTH,
  },
  tallCardButton: {
    width: TALL_CARD_WIDTH,
  },
  cardFrame: {
    height: CARD_HEIGHT,
    overflow: 'hidden',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
    backgroundColor: 'rgba(15,23,42,0.2)',
    shadowColor: '#020617',
    shadowOpacity: 0.42,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 16 },
    elevation: 9,
  },
  tallCardFrame: {
    height: TALL_CARD_HEIGHT,
    overflow: 'hidden',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
    backgroundColor: 'rgba(15,23,42,0.2)',
    shadowColor: '#020617',
    shadowOpacity: 0.44,
    shadowRadius: 26,
    shadowOffset: { width: 0, height: 18 },
    elevation: 10,
  },
  glassInnerBorder: {
    position: 'absolute',
    top: 1,
    right: 1,
    bottom: 1,
    left: 1,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
  },
  glassHighlight: {
    ...StyleSheet.absoluteFillObject,
  },
  glassTint: {
    ...StyleSheet.absoluteFillObject,
  },
  glassTopSheen: {
    position: 'absolute',
    top: 0,
    left: 12,
    right: 12,
    height: 1,
    backgroundColor: 'rgba(255,255,255,0.28)',
    opacity: 0.82,
  },
  glassGlowTopLeft: {
    position: 'absolute',
    left: -14,
    top: -18,
    width: 108,
    height: 66,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  glassGlowCenterLeft: {
    position: 'absolute',
    left: -8,
    top: 12,
    width: 78,
    height: 42,
    borderRadius: 999,
    backgroundColor: 'rgba(56,189,248,0.12)',
  },
  glassGlowBottomRight: {
    position: 'absolute',
    right: -22,
    bottom: -24,
    width: 104,
    height: 66,
    borderRadius: 999,
    backgroundColor: 'rgba(125,211,252,0.12)',
  },
  imageCard: {
    backgroundColor: 'rgba(15,23,42,0.18)',
  },
  imageCardBackdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  imageCardInner: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  imageThumbFrame: {
    height: 36,
    width: 36,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    borderRadius: 11,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
    backgroundColor: 'rgba(255,255,255,0.16)',
    shadowColor: '#0f172a',
    shadowOpacity: 0.22,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 5 },
  },
  imageThumb: {
    height: '100%',
    width: '100%',
  },
  imageThumbFallback: {
    alignItems: 'center',
    justifyContent: 'center',
    height: '100%',
    width: '100%',
    backgroundColor: 'rgba(255,255,255,0.06)',
  },
  imageTextWrap: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'center',
  },
  imageCardTitle: {
    color: '#f8fafc',
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 16,
    textShadowColor: 'rgba(2,6,23,0.78)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  imageDescription: {
    marginTop: 2,
    color: 'rgba(226,232,240,0.88)',
    fontSize: 10,
    lineHeight: 14,
  },
  musicCard: {
    backgroundColor: 'rgba(15,23,42,0.18)',
  },
  waveRow: {
    ...StyleSheet.absoluteFillObject,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    paddingHorizontal: 12,
    opacity: 0.7,
  },
  waveBar: {
    width: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(56,189,248,0.78)',
  },
  waveMask: {
    ...StyleSheet.absoluteFillObject,
  },
  compactCard: {
    backgroundColor: 'rgba(15,23,42,0.18)',
  },
  newsCard: {
    backgroundColor: 'rgba(15,23,42,0.18)',
  },
  newsGlowTop: {
    position: 'absolute',
    left: -12,
    top: -18,
    height: 50,
    width: 92,
    borderRadius: 999,
    backgroundColor: 'rgba(96,165,250,0.18)',
  },
  newsGlowBottom: {
    position: 'absolute',
    bottom: -22,
    right: -10,
    height: 54,
    width: 110,
    borderRadius: 999,
    backgroundColor: 'rgba(59,130,246,0.14)',
  },
  compactCardContent: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  iconTile: {
    height: 36,
    width: 36,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    borderRadius: 11,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
    backgroundColor: 'rgba(255,255,255,0.15)',
    shadowColor: '#0f172a',
    shadowOpacity: 0.22,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 5 },
  },
  musicIconTile: {
    backgroundColor: 'rgba(34,211,238,0.14)',
  },
  newsIconTile: {
    backgroundColor: 'rgba(59,130,246,0.14)',
  },
  iconTileImageOnly: {
    backgroundColor: 'rgba(255,255,255,0.03)',
  },
  tileImage: {
    height: '100%',
    width: '100%',
  },
  compactTextWrap: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'center',
  },
  compactTitle: {
    color: '#f8fafc',
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 16,
    textShadowColor: 'rgba(2,6,23,0.72)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  compactSubtitle: {
    marginTop: 2,
    color: 'rgba(191,219,254,0.86)',
    fontSize: 10,
    lineHeight: 14,
  },
  defaultCard: {
    backgroundColor: 'rgba(15,23,42,0.18)',
  },
  defaultCardImage: {
    ...StyleSheet.absoluteFillObject,
  },
  defaultContent: {
    flex: 1,
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  defaultContentCentered: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  centeredCard: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  eyebrowRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  eyebrowText: {
    color: '#7dd3fc',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.2,
    textTransform: 'uppercase',
  },
  leadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  leadingRowCentered: {
    justifyContent: 'center',
  },
  defaultTitle: {
    color: '#f8fafc',
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 16,
    textShadowColor: 'rgba(2,6,23,0.74)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  defaultTitleCentered: {
    textAlign: 'center',
  },
  defaultTitleOnImage: {
    color: '#fff',
  },
  italicTitle: {
    fontStyle: 'italic',
  },
  defaultDescription: {
    color: 'rgba(226,232,240,0.9)',
    fontSize: 10,
    lineHeight: 14,
  },
  defaultDescriptionOnImage: {
    color: 'rgba(248,250,252,0.9)',
  },
  defaultDescriptionCentered: {
    textAlign: 'center',
  },
  actionPill: {
    marginTop: 8,
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.28)',
    backgroundColor: 'rgba(14,165,233,0.12)',
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  actionPillCentered: {
    alignSelf: 'center',
  },
  actionText: {
    color: '#bae6fd',
    fontSize: 11,
    fontWeight: '600',
  },
  personalizedBadge: {
    position: 'absolute',
    right: 8,
    top: 8,
    zIndex: 2,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.22)',
    backgroundColor: 'rgba(255,255,255,0.12)',
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  previewOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(2,6,23,0.72)',
    padding: 16,
  },
  previewSheet: {
    borderRadius: 24,
    borderWidth: 1,
    borderColor: 'rgba(125,211,252,0.18)',
    backgroundColor: '#020617',
    padding: 18,
  },
  previewHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  previewHeaderText: {
    flex: 1,
    minWidth: 0,
  },
  previewEyebrow: {
    color: '#7dd3fc',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.2,
    textTransform: 'uppercase',
  },
  previewTitle: {
    marginTop: 6,
    color: '#f8fafc',
    fontSize: 18,
    fontWeight: '700',
    lineHeight: 24,
  },
  previewSubtitle: {
    marginTop: 4,
    color: 'rgba(226,232,240,0.82)',
    fontSize: 13,
  },
  previewCloseButton: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.22)',
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  previewCloseButtonText: {
    color: '#cbd5e1',
    fontSize: 12,
    fontWeight: '600',
  },
  previewBody: {
    marginTop: 18,
    gap: 16,
  },
  previewArtworkFrame: {
    alignSelf: 'center',
    height: 112,
    width: 112,
    overflow: 'hidden',
    borderRadius: 22,
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.18)',
    backgroundColor: 'rgba(15,23,42,0.94)',
  },
  previewArtwork: {
    height: '100%',
    width: '100%',
  },
  previewArtworkFallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewControlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  previewPlayButton: {
    height: 48,
    width: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 24,
    backgroundColor: '#0ea5e9',
  },
  previewProgressColumn: {
    flex: 1,
    minWidth: 0,
  },
  previewProgressTrack: {
    height: 8,
    overflow: 'hidden',
    borderRadius: 999,
    backgroundColor: 'rgba(51,65,85,0.9)',
  },
  previewProgressFill: {
    height: '100%',
    borderRadius: 999,
    backgroundColor: '#38bdf8',
  },
  previewTimeRow: {
    marginTop: 8,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  previewTimeLabel: {
    color: '#94a3b8',
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  previewPromptCard: {
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(30,41,59,0.94)',
    backgroundColor: 'rgba(15,23,42,0.82)',
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  previewPromptLabel: {
    color: '#7dd3fc',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.1,
    textTransform: 'uppercase',
  },
  previewPromptText: {
    marginTop: 8,
    color: '#e2e8f0',
    fontSize: 13,
    lineHeight: 20,
  },
});
