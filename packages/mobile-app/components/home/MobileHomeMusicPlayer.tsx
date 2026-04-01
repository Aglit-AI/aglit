import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { ImageSourcePropType } from 'react-native';
import { ActivityIndicator, Image, StyleSheet, Text, TouchableOpacity, View } from 'react-native';

import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { LinearGradient } from 'expo-linear-gradient';
import { Music4, Pause, Play, SkipForward } from 'lucide-react-native';

import { createSuggestionWaveformBars } from './chatLandingSuggestions';
import type { MobileChatLandingMusicPreview } from './chatLandingSuggestions';

const PROTECTED_ASSET_PATH_REGEX = /\/remote-access\/user\/api\/session-assets\//i;

const buildImageSource = (
  uri?: string | null,
  imageRequestHeaders?: Record<string, string>
): ImageSourcePropType | undefined => {
  if (typeof uri !== 'string') {
    return undefined;
  }
  const trimmed = uri.trim();
  if (!trimmed) {
    return undefined;
  }
  if (imageRequestHeaders && PROTECTED_ASSET_PATH_REGEX.test(trimmed)) {
    return { uri: trimmed, headers: imageRequestHeaders };
  }
  return { uri: trimmed };
};

const buildAudioSource = (
  uri?: string | null,
  requestHeaders?: Record<string, string>
): string | { uri: string; headers: Record<string, string> } | null => {
  if (typeof uri !== 'string') {
    return null;
  }
  const trimmed = uri.trim();
  if (!trimmed) {
    return null;
  }
  if (requestHeaders && PROTECTED_ASSET_PATH_REGEX.test(trimmed)) {
    return { uri: trimmed, headers: requestHeaders };
  }
  return trimmed;
};

const formatTime = (seconds: number): string => {
  const safeSeconds = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const minutes = Math.floor(safeSeconds / 60);
  const remainder = safeSeconds % 60;
  return `${minutes}:${remainder.toString().padStart(2, '0')}`;
};

export function MobileHomeMusicPlayer({
  preview,
  playlist,
  imageRequestHeaders,
  compact = false,
}: {
  preview: MobileChatLandingMusicPreview | null;
  playlist?: MobileChatLandingMusicPreview[];
  imageRequestHeaders?: Record<string, string>;
  compact?: boolean;
}) {
  const normalizedPlaylist = useMemo(() => {
    const items = (playlist ?? []).filter(Boolean);
    if (items.length > 0) {
      return items;
    }
    return preview ? [preview] : [];
  }, [playlist, preview]);
  const [trackIndex, setTrackIndex] = useState(0);
  const activePreview = normalizedPlaylist[trackIndex] ?? preview;

  useEffect(() => {
    void setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: false,
      interruptionMode: 'mixWithOthers',
    }).catch(error => {
      console.warn('[mobile home music] Failed to set audio mode', error);
    });
  }, []);

  useEffect(() => {
    if (trackIndex < normalizedPlaylist.length) {
      return;
    }
    setTrackIndex(0);
  }, [normalizedPlaylist.length, trackIndex]);

  if (!activePreview) {
    return null;
  }

  return (
    <MobileHomeMusicPlayerContent
      activePreview={activePreview}
      normalizedPlaylist={normalizedPlaylist}
      trackIndex={trackIndex}
      setTrackIndex={setTrackIndex}
      imageRequestHeaders={imageRequestHeaders}
      compact={compact}
    />
  );
}

function MobileHomeMusicPlayerContent({
  activePreview,
  normalizedPlaylist,
  trackIndex,
  setTrackIndex,
  imageRequestHeaders,
  compact,
}: {
  activePreview: MobileChatLandingMusicPreview;
  normalizedPlaylist: MobileChatLandingMusicPreview[];
  trackIndex: number;
  setTrackIndex: Dispatch<SetStateAction<number>>;
  imageRequestHeaders?: Record<string, string>;
  compact: boolean;
}) {
  const resumePlaybackOnTrackChangeRef = useRef(false);
  const artworkSource = buildImageSource(activePreview.albumArtUrl, imageRequestHeaders);
  const hasAudioSource =
    typeof activePreview.audioUrl === 'string' && activePreview.audioUrl.trim().length > 0;
  const canGoNext = normalizedPlaylist.length > 1;
  const waveformBars = useMemo(
    () =>
      createSuggestionWaveformBars(
        `${activePreview.title ?? 'track'}:${activePreview.artist ?? ''}`
      ),
    [activePreview.artist, activePreview.title]
  );

  if (!hasAudioSource) {
    if (compact) {
      return (
        <View style={styles.compactPlayerCard}>
          <LinearGradient
            colors={['rgba(255,255,255,0.14)', 'rgba(148,163,184,0.08)', 'rgba(2,6,23,0.34)']}
            locations={[0, 0.46, 1]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={StyleSheet.absoluteFillObject}
          />
          <View style={styles.compactPlayerInnerBorder} pointerEvents="none" />

          <View style={styles.compactPlayerContent}>
            <View style={styles.compactWaveColumn}>
              <Text style={styles.compactTrackTitle} numberOfLines={1}>
                {activePreview.title}
              </Text>
              <View style={styles.compactWaveformRow}>
                {waveformBars.map((bar, index) => (
                  <View
                    key={`${activePreview.title}-bar-${index}`}
                    style={[
                      styles.compactWaveformBar,
                      {
                        height: 7 + bar * 12,
                        opacity: 0.3,
                        backgroundColor: 'rgba(191,219,254,0.46)',
                      },
                    ]}
                  />
                ))}
              </View>
            </View>

            <View style={styles.compactControlsRow}>
              <TouchableOpacity
                style={[styles.compactControlButton, styles.compactControlButtonDisabled]}
                activeOpacity={0.86}
                disabled
              >
                <Play size={15} color="rgba(248,250,252,0.45)" strokeWidth={2.3} />
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.compactControlButton,
                  !canGoNext && styles.compactControlButtonDisabled,
                ]}
                onPress={() => {
                  if (!canGoNext) {
                    return;
                  }
                  setTrackIndex(current => (current + 1) % normalizedPlaylist.length);
                }}
                activeOpacity={0.86}
                disabled={!canGoNext}
              >
                <SkipForward
                  size={15}
                  color={canGoNext ? '#f8fafc' : 'rgba(248,250,252,0.45)'}
                  strokeWidth={2.2}
                />
              </TouchableOpacity>
            </View>
          </View>
        </View>
      );
    }

    return (
      <View style={styles.playerCard}>
        <LinearGradient
          colors={['rgba(59,130,246,0.22)', 'rgba(14,165,233,0.12)', 'rgba(2,6,23,0.8)']}
          locations={[0, 0.34, 1]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={StyleSheet.absoluteFillObject}
        />
        <View style={styles.playerInnerBorder} pointerEvents="none" />

        <View style={styles.playerRow}>
          <View style={styles.artworkFrame}>
            {artworkSource ? (
              <Image source={artworkSource} style={styles.artwork} resizeMode="cover" />
            ) : (
              <View style={styles.artworkFallback}>
                <Music4 size={20} color="#cffafe" strokeWidth={2.1} />
              </View>
            )}
          </View>

          <View style={styles.playerTextColumn}>
            <Text style={styles.playerEyebrow}>Your soundtrack</Text>
            <Text style={styles.playerTitle} numberOfLines={1}>
              {activePreview.title}
            </Text>
            {activePreview.artist ? (
              <Text style={styles.playerArtist} numberOfLines={1}>
                {activePreview.artist}
              </Text>
            ) : null}
          </View>

          <TouchableOpacity
            style={[styles.playButton, styles.playButtonDisabled]}
            activeOpacity={0.86}
            disabled
          >
            <Play size={18} color="rgba(248,250,252,0.45)" strokeWidth={2.3} />
          </TouchableOpacity>
        </View>

        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: '3%' }]} />
        </View>

        <View style={styles.metaRow}>
          <Text style={styles.timeLabel}>0:00</Text>
          {activePreview.prompt ? (
            <Text style={styles.promptLabel} numberOfLines={1}>
              {activePreview.prompt}
            </Text>
          ) : (
            <View />
          )}
          <Text style={styles.timeLabel}>0:00</Text>
        </View>
      </View>
    );
  }

  const audioSource = useMemo(
    () => buildAudioSource(activePreview.audioUrl, imageRequestHeaders),
    [activePreview.audioUrl, imageRequestHeaders]
  );
  const player = useAudioPlayer(audioSource, {
    updateInterval: 250,
    downloadFirst: true,
    keepAudioSessionActive: false,
  });
  const status = useAudioPlayerStatus(player);

  useEffect(() => {
    if (!resumePlaybackOnTrackChangeRef.current) {
      return;
    }
    resumePlaybackOnTrackChangeRef.current = false;
    const timeoutId = setTimeout(() => {
      player.play();
    }, 80);
    return () => {
      clearTimeout(timeoutId);
    };
  }, [player]);

  const progressRatio =
    status.duration > 0 ? Math.min(Math.max(status.currentTime / status.duration, 0), 1) : 0;
  const activeWaveIndex = Math.max(
    1,
    Math.round(progressRatio * Math.max(waveformBars.length - 1, 1))
  );

  if (compact) {
    return (
      <View style={styles.compactPlayerCard}>
        <LinearGradient
          colors={['rgba(255,255,255,0.14)', 'rgba(148,163,184,0.08)', 'rgba(2,6,23,0.34)']}
          locations={[0, 0.46, 1]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={StyleSheet.absoluteFillObject}
        />
        <View style={styles.compactPlayerInnerBorder} pointerEvents="none" />

        <View style={styles.compactPlayerContent}>
          <View style={styles.compactWaveColumn}>
            <Text style={styles.compactTrackTitle} numberOfLines={1}>
              {activePreview.title}
            </Text>
            <View style={styles.compactWaveformRow}>
              {waveformBars.map((bar, index) => {
                const isActiveBar = index <= activeWaveIndex;
                return (
                  <View
                    key={`${activePreview.title}-bar-${index}`}
                    style={[
                      styles.compactWaveformBar,
                      {
                        height: 7 + bar * 12,
                        opacity: isActiveBar ? (status.playing ? 0.98 : 0.76) : 0.3,
                        backgroundColor: isActiveBar
                          ? 'rgba(255,255,255,0.96)'
                          : 'rgba(191,219,254,0.46)',
                      },
                    ]}
                  />
                );
              })}
            </View>
          </View>

          <View style={styles.compactControlsRow}>
            <TouchableOpacity
              style={[
                styles.compactControlButton,
              ]}
              onPress={() => {
                if (status.playing) {
                  player.pause();
                  return;
                }
                player.play();
              }}
              activeOpacity={0.86}
            >
              {status.isBuffering ? (
                <ActivityIndicator size="small" color="#f8fafc" />
              ) : status.playing ? (
                <Pause size={15} color="#f8fafc" strokeWidth={2.3} />
              ) : (
                <Play size={15} color="#f8fafc" strokeWidth={2.3} />
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                styles.compactControlButton,
                !canGoNext && styles.compactControlButtonDisabled,
              ]}
              onPress={() => {
                if (!canGoNext) {
                  return;
                }
                resumePlaybackOnTrackChangeRef.current = status.playing;
                player.pause();
                setTrackIndex(current => (current + 1) % normalizedPlaylist.length);
              }}
              activeOpacity={0.86}
              disabled={!canGoNext}
            >
              <SkipForward
                size={15}
                color={canGoNext ? '#f8fafc' : 'rgba(248,250,252,0.45)'}
                strokeWidth={2.2}
              />
            </TouchableOpacity>
          </View>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.playerCard}>
      <LinearGradient
        colors={['rgba(59,130,246,0.22)', 'rgba(14,165,233,0.12)', 'rgba(2,6,23,0.8)']}
        locations={[0, 0.34, 1]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={StyleSheet.absoluteFillObject}
      />
      <View style={styles.playerInnerBorder} pointerEvents="none" />

      <View style={styles.playerRow}>
        <View style={styles.artworkFrame}>
          {artworkSource ? (
            <Image source={artworkSource} style={styles.artwork} resizeMode="cover" />
          ) : (
            <View style={styles.artworkFallback}>
              <Music4 size={20} color="#cffafe" strokeWidth={2.1} />
            </View>
          )}
        </View>

        <View style={styles.playerTextColumn}>
          <Text style={styles.playerEyebrow}>Your soundtrack</Text>
          <Text style={styles.playerTitle} numberOfLines={1}>
            {activePreview.title}
          </Text>
          {activePreview.artist ? (
            <Text style={styles.playerArtist} numberOfLines={1}>
              {activePreview.artist}
            </Text>
          ) : null}
        </View>

        <TouchableOpacity
          style={styles.playButton}
          onPress={() => {
            if (status.playing) {
              player.pause();
              return;
            }
            player.play();
          }}
          activeOpacity={0.86}
        >
          {status.isBuffering ? (
            <ActivityIndicator size="small" color="#f8fafc" />
          ) : status.playing ? (
            <Pause size={18} color="#f8fafc" strokeWidth={2.3} />
          ) : (
            <Play size={18} color="#f8fafc" strokeWidth={2.3} />
          )}
        </TouchableOpacity>
      </View>

      <View style={styles.progressTrack}>
        <View style={[styles.progressFill, { width: `${Math.max(3, progressRatio * 100)}%` }]} />
      </View>

      <View style={styles.metaRow}>
        <Text style={styles.timeLabel}>{formatTime(status.currentTime)}</Text>
        {activePreview.prompt ? (
          <Text style={styles.promptLabel} numberOfLines={1}>
            {activePreview.prompt}
          </Text>
        ) : (
          <View />
        )}
        <Text style={styles.timeLabel}>{formatTime(status.duration)}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  playerCard: {
    overflow: 'hidden',
    borderRadius: 24,
    borderWidth: 1,
    borderColor: 'rgba(125,211,252,0.18)',
    backgroundColor: 'rgba(2,6,23,0.84)',
    paddingHorizontal: 14,
    paddingVertical: 14,
    shadowColor: '#020617',
    shadowOpacity: 0.24,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
    elevation: 4,
  },
  compactPlayerCard: {
    overflow: 'hidden',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
    backgroundColor: 'rgba(255,255,255,0.06)',
    paddingHorizontal: 10,
    paddingVertical: 9,
    shadowColor: '#020617',
    shadowOpacity: 0.16,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 8 },
    elevation: 3,
  },
  compactPlayerInnerBorder: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.05)',
  },
  compactPlayerContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  compactWaveColumn: {
    flex: 1,
    minWidth: 0,
    gap: 7,
  },
  compactTrackTitle: {
    color: '#f8fafc',
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: -0.1,
  },
  compactWaveformRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 2,
    height: 20,
  },
  compactWaveformBar: {
    width: 3,
    borderRadius: 999,
  },
  compactControlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  compactControlButton: {
    height: 30,
    width: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.1)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
  },
  compactControlButtonDisabled: {
    opacity: 0.5,
  },
  playerInnerBorder: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.06)',
  },
  playerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  artworkFrame: {
    height: 54,
    width: 54,
    overflow: 'hidden',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.18)',
    backgroundColor: 'rgba(15,23,42,0.94)',
  },
  artwork: {
    height: '100%',
    width: '100%',
  },
  artworkFallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playerTextColumn: {
    flex: 1,
    minWidth: 0,
  },
  playerEyebrow: {
    color: '#7dd3fc',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.1,
    textTransform: 'uppercase',
  },
  playerTitle: {
    marginTop: 4,
    color: '#f8fafc',
    fontSize: 15,
    fontWeight: '700',
  },
  playerArtist: {
    marginTop: 2,
    color: 'rgba(226,232,240,0.82)',
    fontSize: 12,
  },
  playButton: {
    height: 44,
    width: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 22,
    backgroundColor: '#0ea5e9',
  },
  playButtonDisabled: {
    backgroundColor: 'rgba(51,65,85,0.92)',
  },
  progressTrack: {
    marginTop: 12,
    height: 7,
    overflow: 'hidden',
    borderRadius: 999,
    backgroundColor: 'rgba(51,65,85,0.88)',
  },
  progressFill: {
    height: '100%',
    borderRadius: 999,
    backgroundColor: '#38bdf8',
  },
  metaRow: {
    marginTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  timeLabel: {
    color: '#94a3b8',
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  promptLabel: {
    flex: 1,
    color: 'rgba(226,232,240,0.78)',
    fontSize: 11,
    textAlign: 'center',
  },
});
