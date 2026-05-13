import { useEffect, useMemo, useRef, useState } from 'react';
import type { ImageSourcePropType } from 'react-native';
import {
  Animated,
  Image,
  StyleSheet,
  Text,
  TouchableOpacity,
  TouchableWithoutFeedback,
  View,
} from 'react-native';
import Svg, { Defs, Line, Pattern, RadialGradient, Rect, Stop } from 'react-native-svg';
import { WebView } from 'react-native-webview';

import { LinearGradient } from 'expo-linear-gradient';
import { MapPin, Sparkles, X } from 'lucide-react-native';

import { MobileAppModal } from '../common/MobileAppModal';
import {
  type MobileHomePersonalizationSourceDescriptor,
  MobileHomeSourceInline,
  MobileHomeSourceList,
} from './homePersonalizationSourceDisplay';

type ActiveBackgroundDetails = {
  title: string;
  prompt: string | null;
  locationLabel: string | null;
  specialEventLabel: string | null;
  imageGenProvider: string | null;
  promptLabel?: string | null;
  sources?: MobileHomePersonalizationSourceDescriptor[];
  originalImageUrl: string | null;
  hasDetails: boolean;
};

type MobileAppBackgroundProps = {
  hasSession: boolean;
  backgroundSource?: ImageSourcePropType | null;
  backgroundKey?: string;
  backgroundMediaType?: 'image' | 'video' | null;
  backgroundVideoUri?: string | null;
  backgroundLoading?: boolean;
  themeGradientColors?: readonly [string, string, string] | null;
  activeBackgroundDetails?: ActiveBackgroundDetails | null;
  windowWidth: number;
  windowHeight: number;
};

const BACKGROUND_LAYER_FADE_DURATION_MS = 220;
const MOTION_WEBVIEW_SECURE_BASE_URL = 'https://aglit.ai/';

const escapeHtmlAttribute = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

const escapeHtmlText = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const extractUriFromImageSource = (source?: ImageSourcePropType | null): string | null => {
  if (!source || Array.isArray(source) || typeof source !== 'object') {
    return null;
  }
  if (!('uri' in source)) {
    return null;
  }
  const candidate = source.uri;
  return typeof candidate === 'string' && candidate.length > 0 ? candidate : null;
};

const buildMediaBaseUrl = (uri?: string | null): string | undefined => {
  if (!uri?.startsWith('file://')) {
    return undefined;
  }
  const lastSlashIndex = uri.lastIndexOf('/');
  if (lastSlashIndex < 0) {
    return undefined;
  }
  return uri.slice(0, lastSlashIndex + 1);
};

export function MobileAppBackground({
  hasSession,
  backgroundSource,
  backgroundKey,
  backgroundMediaType,
  backgroundVideoUri,
  themeGradientColors,
  activeBackgroundDetails,
  windowWidth,
  windowHeight,
}: MobileAppBackgroundProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [activeMotionLayer, setActiveMotionLayer] = useState<{
    key: string;
    html: string;
    baseUrl?: string;
  } | null>(null);
  const [pendingMotionLayer, setPendingMotionLayer] = useState<{
    key: string;
    html: string;
    baseUrl?: string;
  } | null>(null);
  const [transitioningMotionLayerKey, setTransitioningMotionLayerKey] = useState<string | null>(
    null
  );
  const motionLayerFadeAnim = useRef(new Animated.Value(1)).current;
  const primarySource = activeBackgroundDetails?.sources?.[0] ?? null;
  const showCaption = Boolean(activeBackgroundDetails?.prompt);
  const pendingMotionLayerRef = useRef(pendingMotionLayer);
  pendingMotionLayerRef.current = pendingMotionLayer;
  const backgroundImageUri = useMemo(
    () => extractUriFromImageSource(backgroundSource),
    [backgroundSource]
  );
  const mediaUri = backgroundMediaType === 'video' ? backgroundVideoUri : backgroundImageUri;
  const mediaBaseUrl = useMemo(() => buildMediaBaseUrl(mediaUri), [mediaUri]);
  const fallbackGradientColors = useMemo<[string, string, string]>(() => {
    if (themeGradientColors && themeGradientColors.length === 3) {
      return [
        themeGradientColors[0] ?? '#0f172a',
        themeGradientColors[1] ?? themeGradientColors[0] ?? '#111827',
        themeGradientColors[2] ?? themeGradientColors[1] ?? '#020617',
      ];
    }
    return ['#0f172a', '#111827', '#020617'];
  }, [themeGradientColors]);
  const hasExplicitThemeGradient = Boolean(themeGradientColors && themeGradientColors.length === 3);
  const leftGlowColor = hasExplicitThemeGradient
    ? (fallbackGradientColors[0] ?? '#38bdf8')
    : '#38bdf8';
  const rightGlowColor = hasExplicitThemeGradient
    ? (fallbackGradientColors[2] ?? fallbackGradientColors[1] ?? '#2563eb')
    : '#2563eb';
  useEffect(() => {
    console.log('[mobile background] resolved theme fallback', {
      hasSession,
      backgroundKey: backgroundKey ?? null,
      backgroundMediaType: backgroundMediaType ?? null,
      hasBackgroundSource: Boolean(backgroundSource),
      themeGradientColors: themeGradientColors ?? null,
      fallbackGradientColors,
    });
  }, [
    backgroundKey,
    backgroundMediaType,
    backgroundSource,
    fallbackGradientColors,
    hasSession,
    themeGradientColors,
  ]);
  const motionBackgroundHtml = useMemo(() => {
    const isVideo = backgroundMediaType === 'video' && Boolean(backgroundVideoUri);
    const isImage = backgroundMediaType !== 'video' && Boolean(backgroundImageUri);
    if (!isVideo && !isImage) {
      return null;
    }
    const activeUri = isVideo ? backgroundVideoUri : backgroundImageUri;
    if (!activeUri) {
      return null;
    }
    const escapedUri = escapeHtmlAttribute(activeUri);
    const mediaMarkup = isVideo
      ? `<video id="background-media" autoplay muted loop playsinline webkit-playsinline preload="auto">
      <source src="${escapedUri}" type="video/mp4" />
    </video>`
      : `<div id="background-media" style="background-image:url(&quot;${escapedUri}&quot;);"></div>`;
    const mediaStyle = isVideo
      ? `
      #background-media {
        object-fit: cover;
        object-position: center center;
      }
      `
      : `
      #background-media {
        background-position: center center;
        background-repeat: no-repeat;
        background-size: cover;
      }
      `;
    const mediaKindLabel = escapeHtmlText(isVideo ? 'video' : 'image');
    return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
    <style>
      html, body {
        margin: 0;
        width: 100%;
        height: 100%;
        overflow: hidden;
        background: #020617;
      }
      #media-shell {
        position: absolute;
        left: -6%;
        top: -6%;
        width: 112%;
        height: 112%;
        overflow: hidden;
      }
      #background-media {
        position: absolute;
        inset: 0;
        display: block;
        width: 100%;
        height: 100%;
        filter: saturate(1.04) contrast(1.02) brightness(1.02);
        transform: translate3d(0px, 0px, 0px) scale(1.04);
        transform-origin: center center;
        will-change: transform;
        opacity: 0;
        transition: opacity 180ms ease;
      }
      ${mediaStyle}
      #media-shell.ready #background-media {
        opacity: 1;
      }
    </style>
  </head>
  <body>
    <div id="media-shell">${mediaMarkup}</div>
    <script>
      (function () {
        var mediaKind = "${mediaKindLabel}";
        var post = function (message) {
          try {
            window.ReactNativeWebView && window.ReactNativeWebView.postMessage(message);
          } catch (error) {}
        };
        var media = document.getElementById('background-media');
        if (!media) {
          post('background-media-missing');
          return;
        }
        var mediaShell = document.getElementById('media-shell');
        var markReady = function () {
          if (mediaShell) {
            mediaShell.classList.add('ready');
          }
        };

        var targetX = 0;
        var targetY = 0;
        var currentX = 0;
        var currentY = 0;
        var maxTiltX = 16;
        var maxTiltY = 12;
        var sawSensorEvent = false;
        var autoDriftStarted = false;

        var applyTransform = function () {
          currentX += (targetX - currentX) * 0.12;
          currentY += (targetY - currentY) * 0.12;
          media.style.transform =
            'translate3d(' + currentX.toFixed(2) + 'px,' + currentY.toFixed(2) + 'px,0) scale(1.04)';
          window.requestAnimationFrame(applyTransform);
        };
        window.requestAnimationFrame(applyTransform);

        var clamp = function (value, limit) {
          return Math.max(-limit, Math.min(limit, value));
        };

        var handleOrientation = function (event) {
          if (typeof event.gamma !== 'number' && typeof event.beta !== 'number') {
            return;
          }
          sawSensorEvent = true;
          var gamma = typeof event.gamma === 'number' ? clamp(event.gamma, 25) : 0;
          var beta = typeof event.beta === 'number' ? clamp(event.beta, 25) : 0;
          targetX = (-gamma / 25) * maxTiltX;
          targetY = (-beta / 25) * maxTiltY;
        };
        var handleMotion = function (event) {
          if (!event || !event.rotationRate) {
            return;
          }
          var rateBeta = typeof event.rotationRate.beta === 'number' ? event.rotationRate.beta : 0;
          var rateGamma = typeof event.rotationRate.gamma === 'number' ? event.rotationRate.gamma : 0;
          if (!rateBeta && !rateGamma) {
            return;
          }
          sawSensorEvent = true;
          targetX = clamp(targetX - rateGamma * 0.02, maxTiltX);
          targetY = clamp(targetY + rateBeta * 0.02, maxTiltY);
        };
        var startAutoDrift = function () {
          if (autoDriftStarted) {
            return;
          }
          autoDriftStarted = true;
          post('background-motion-auto-drift:' + mediaKind);
          var phase = 0;
          window.setInterval(function () {
            phase += 0.04;
            targetX = Math.sin(phase) * (maxTiltX * 0.35);
            targetY = Math.cos(phase * 0.82) * (maxTiltY * 0.35);
          }, 16);
        };
        var finalizeSensorState = function () {
          window.setTimeout(function () {
            if (sawSensorEvent) {
              post('background-motion-sensor-active:' + mediaKind);
              return;
            }
            post('background-motion-no-sensor-events:' + mediaKind);
            startAutoDrift();
          }, 1400);
        };
        var attachMotionListeners = function () {
          if (!window.DeviceOrientationEvent && !window.DeviceMotionEvent) {
            post('background-motion-unavailable:' + mediaKind);
            startAutoDrift();
            return;
          }
          if (window.DeviceOrientationEvent) {
            window.addEventListener('deviceorientation', handleOrientation, true);
          }
          if (window.DeviceMotionEvent) {
            window.addEventListener('devicemotion', handleMotion, true);
          }
          post('background-motion-listener-attached:' + mediaKind);
          finalizeSensorState();
        };
        var requestMotionPermissionAndAttach = function () {
          var permissionRequester = null;
          if (
            window.DeviceOrientationEvent &&
            typeof window.DeviceOrientationEvent.requestPermission === 'function'
          ) {
            permissionRequester = window.DeviceOrientationEvent.requestPermission.bind(
              window.DeviceOrientationEvent
            );
          } else if (
            window.DeviceMotionEvent &&
            typeof window.DeviceMotionEvent.requestPermission === 'function'
          ) {
            permissionRequester = window.DeviceMotionEvent.requestPermission.bind(
              window.DeviceMotionEvent
            );
          }
          if (!permissionRequester) {
            attachMotionListeners();
            return;
          }
          try {
            var permissionResult = permissionRequester();
            if (permissionResult && typeof permissionResult.then === 'function') {
              permissionResult
                .then(function (state) {
                  if (state === 'granted') {
                    attachMotionListeners();
                    return;
                  }
                  post('background-motion-permission-denied:' + mediaKind);
                  startAutoDrift();
                })
                .catch(function () {
                  post('background-motion-permission-error:' + mediaKind);
                  startAutoDrift();
                });
              return;
            }
            attachMotionListeners();
          } catch (error) {
            post('background-motion-permission-error:' + mediaKind);
            startAutoDrift();
          }
        };
        requestMotionPermissionAndAttach();

        if (mediaKind === 'video') {
          media.addEventListener('error', function () {
            post('background-media-error:' + mediaKind);
          });
          media.addEventListener('loadedmetadata', function () {
            post('background-video-loadedmetadata');
          });
          media.addEventListener('canplay', function () {
            markReady();
            post('background-video-canplay');
          });
          media.addEventListener('playing', function () {
            markReady();
            post('background-video-playing');
          });
          var playAttempt = media.play && media.play();
          if (playAttempt && typeof playAttempt.catch === 'function') {
            playAttempt.catch(function () {
              post('background-video-play-rejected');
            });
          } else {
            post('background-video-play-invoked');
          }
        } else {
          var preloadImage = new Image();
          preloadImage.onload = function () {
            markReady();
            post('background-image-loaded');
          };
          preloadImage.onerror = function () {
            post('background-media-error:' + mediaKind);
          };
          preloadImage.src = "${escapedUri}";
        }
      })();
    </script>
  </body>
</html>`;
  }, [backgroundImageUri, backgroundMediaType, backgroundVideoUri]);
  const nextMotionLayer = useMemo(() => {
    if (!motionBackgroundHtml) {
      return null;
    }
    return {
      key: backgroundKey ?? 'background',
      html: motionBackgroundHtml,
      baseUrl: mediaBaseUrl ?? MOTION_WEBVIEW_SECURE_BASE_URL,
    };
  }, [backgroundKey, mediaBaseUrl, motionBackgroundHtml]);

  useEffect(() => {
    if (!nextMotionLayer) {
      motionLayerFadeAnim.stopAnimation();
      motionLayerFadeAnim.setValue(1);
      setTransitioningMotionLayerKey(null);
      setActiveMotionLayer(null);
      setPendingMotionLayer(null);
      return;
    }
    setActiveMotionLayer(current => {
      if (!current) {
        return nextMotionLayer;
      }
      return current;
    });
    setPendingMotionLayer(current => {
      if (activeMotionLayer?.key === nextMotionLayer.key) {
        return null;
      }
      if (!activeMotionLayer) {
        return null;
      }
      if (current?.key === nextMotionLayer.key) {
        return current;
      }
      return nextMotionLayer;
    });
  }, [activeMotionLayer, nextMotionLayer]);

  useEffect(
    () => () => {
      motionLayerFadeAnim.stopAnimation();
    },
    [motionLayerFadeAnim]
  );

  const handleMotionLayerReady = (layerKey: string) => {
    const nextLayer = pendingMotionLayerRef.current;
    if (!nextLayer || nextLayer.key !== layerKey) {
      return;
    }
    motionLayerFadeAnim.stopAnimation();
    motionLayerFadeAnim.setValue(0);
    setTransitioningMotionLayerKey(layerKey);
    Animated.timing(motionLayerFadeAnim, {
      toValue: 1,
      duration: BACKGROUND_LAYER_FADE_DURATION_MS,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (!finished) {
        return;
      }
      setActiveMotionLayer(current => {
        const pendingLayer = pendingMotionLayerRef.current;
        if (!pendingLayer || pendingLayer.key !== layerKey) {
          return current;
        }
        return pendingLayer;
      });
      setPendingMotionLayer(current => (current?.key === layerKey ? null : current));
      setTransitioningMotionLayerKey(current => (current === layerKey ? null : current));
      motionLayerFadeAnim.setValue(1);
    });
  };

  const renderMotionWebView = (
    layer: {
      key: string;
      html: string;
      baseUrl?: string;
    },
    visibility: 'visible' | 'hidden'
  ) => (
    <Animated.View
      key={`mobile-app-background:${layer.key}`}
      pointerEvents="none"
      style={[
        styles.personalizedBackgroundVideoLayer,
        visibility === 'visible'
          ? styles.visibleBackgroundVideoLayer
          : transitioningMotionLayerKey === layer.key
            ? { opacity: motionLayerFadeAnim }
            : styles.hiddenBackgroundVideoLayer,
      ]}
    >
      <WebView
        source={{
          html: layer.html,
          baseUrl: layer.baseUrl ?? MOTION_WEBVIEW_SECURE_BASE_URL,
        }}
        style={styles.personalizedBackgroundVideo}
        originWhitelist={['*']}
        scrollEnabled={false}
        bounces={false}
        javaScriptEnabled
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        allowsFullscreenVideo={false}
        overScrollMode="never"
        pointerEvents="none"
        onLoadStart={() => {
          console.log('[mobile background] video webview load start', {
            backgroundKey: layer.key,
            backgroundImageUri,
            backgroundVideoUri,
            visibility,
          });
        }}
        onLoadEnd={() => {
          console.log('[mobile background] video webview load end', {
            backgroundKey: layer.key,
            backgroundImageUri,
            backgroundVideoUri,
            visibility,
          });
        }}
        onError={event => {
          console.warn('[mobile background] video webview error', {
            backgroundKey: layer.key,
            backgroundImageUri,
            backgroundVideoUri,
            nativeEvent: event.nativeEvent,
            visibility,
          });
        }}
        onHttpError={event => {
          console.warn('[mobile background] video webview http error', {
            backgroundKey: layer.key,
            backgroundImageUri,
            backgroundVideoUri,
            nativeEvent: event.nativeEvent,
            visibility,
          });
        }}
        onMessage={event => {
          const message = event.nativeEvent.data;
          console.log('[mobile background] video webview message', {
            backgroundKey: layer.key,
            backgroundImageUri,
            backgroundVideoUri,
            message,
            visibility,
          });
          if (
            visibility === 'hidden' &&
            (message === 'background-image-loaded' ||
              message === 'background-video-canplay' ||
              message === 'background-video-playing')
          ) {
            handleMotionLayerReady(layer.key);
          }
        }}
      />
    </Animated.View>
  );
  const renderedMotionLayers = useMemo(() => {
    const layers: Array<{
      layer: { key: string; html: string; baseUrl?: string };
      visibility: 'visible' | 'hidden';
    }> = [];
    if (activeMotionLayer) {
      layers.push({ layer: activeMotionLayer, visibility: 'visible' });
    }
    if (pendingMotionLayer && pendingMotionLayer.key !== activeMotionLayer?.key) {
      layers.push({ layer: pendingMotionLayer, visibility: 'hidden' });
    }
    return layers;
  }, [activeMotionLayer, pendingMotionLayer]);

  return (
    <>
      {hasExplicitThemeGradient ? (
        <LinearGradient
          colors={fallbackGradientColors}
          locations={[0, 0.48, 1]}
          start={{ x: 0.08, y: 0 }}
          end={{ x: 0.92, y: 1 }}
          style={styles.gradientBackground}
        />
      ) : (
        <View style={styles.gradientBackground} />
      )}

      {hasSession && (backgroundSource || motionBackgroundHtml) ? (
        <View pointerEvents="none" style={styles.personalizedBackgroundLayer}>
          {backgroundSource ? (
            <Image
              key={backgroundKey ?? 'mobile-app-background'}
              source={backgroundSource}
              style={styles.personalizedBackgroundImage}
              resizeMode="cover"
            />
          ) : null}
          {renderedMotionLayers.map(({ layer, visibility }) =>
            renderMotionWebView(layer, visibility)
          )}
          <LinearGradient
            colors={['rgba(2,6,23,0.01)', 'rgba(2,6,23,0.08)', 'rgba(2,6,23,0.28)']}
            locations={[0, 0.52, 1]}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 1 }}
            style={StyleSheet.absoluteFillObject}
          />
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
            <MobileHomeSourceInline
              source={primarySource}
              text={activeBackgroundDetails?.prompt ?? null}
              textStyle={styles.captionText}
              containerStyle={styles.captionInline}
            />
          </TouchableOpacity>
        </View>
      ) : null}

      <View pointerEvents="none" style={styles.cosmosAtmosphereLayer}>
        <Svg width={windowWidth} height={windowHeight} style={StyleSheet.absoluteFill}>
          <Defs>
            <RadialGradient id="mobileCosmosGlowLeft" cx="14%" cy="12%" rx="58%" ry="46%">
              <Stop
                offset="0%"
                stopColor={leftGlowColor}
                stopOpacity={hasExplicitThemeGradient ? '0.2' : '0.14'}
              />
              <Stop offset="100%" stopColor={leftGlowColor} stopOpacity="0" />
            </RadialGradient>
            <RadialGradient id="mobileCosmosGlowRight" cx="86%" cy="86%" rx="56%" ry="48%">
              <Stop
                offset="0%"
                stopColor={rightGlowColor}
                stopOpacity={hasExplicitThemeGradient ? '0.22' : '0.16'}
              />
              <Stop offset="100%" stopColor={rightGlowColor} stopOpacity="0" />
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

      <MobileAppModal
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
                    <MobileHomeSourceList
                      sources={activeBackgroundDetails?.sources}
                      textStyle={styles.detailsMetaText}
                      containerStyle={styles.detailsSourceList}
                    />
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
                      <Text style={styles.detailsPromptLabel}>
                        {activeBackgroundDetails?.promptLabel ?? 'Generation Prompt'}
                      </Text>
                    </View>
                    <Text style={styles.detailsPromptText}>{activeBackgroundDetails.prompt}</Text>
                  </View>
                ) : null}
              </View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </MobileAppModal>
    </>
  );
}

const styles = StyleSheet.create({
  personalizedBackgroundLayer: {
    ...StyleSheet.absoluteFillObject,
  },
  personalizedBackgroundImage: {
    ...StyleSheet.absoluteFillObject,
    opacity: 0.84,
  },
  personalizedBackgroundVideo: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'transparent',
    opacity: 0.9,
  },
  personalizedBackgroundVideoLayer: {
    ...StyleSheet.absoluteFillObject,
  },
  visibleBackgroundVideoLayer: {
    opacity: 1,
  },
  hiddenBackgroundVideoLayer: {
    opacity: 0,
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
  captionDock: {
    position: 'absolute',
    left: 18,
    right: 88,
    bottom: 24,
  },
  captionButton: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
  },
  captionInline: {
    alignItems: 'center',
    gap: 8,
  },
  captionText: {
    flexShrink: 1,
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
    color: 'rgba(203,213,225,0.9)',
    fontSize: 12,
    lineHeight: 16,
  },
  detailsSourceList: {
    marginTop: 8,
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
