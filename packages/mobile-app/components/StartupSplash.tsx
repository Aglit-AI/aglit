import { mobileAppBoundDomains } from '../config/mobileBrowserPolicy';
import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Asset } from 'expo-asset';
import { WebView } from 'react-native-webview';

const STARTUP_VIDEO_MODULE = require('../assets/aglit-splash-screen.mp4');

const escapeHtmlAttribute = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

type StartupSplashProps = {
  onPlaybackComplete?: () => void;
};

export function StartupSplash({ onPlaybackComplete }: StartupSplashProps): React.JSX.Element {
  const [videoUri, setVideoUri] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    const loadVideo = async () => {
      try {
        const asset = Asset.fromModule(STARTUP_VIDEO_MODULE);
        if (!asset.localUri) {
          await asset.downloadAsync();
        }
        if (!cancelled) {
          setVideoUri(asset.localUri ?? asset.uri ?? null);
        }
      } catch (error) {
        console.warn('[StartupSplash] Failed to resolve splash video asset', error);
      }
    };

    void loadVideo();

    return () => {
      cancelled = true;
    };
  }, []);

  const videoHtml = useMemo(() => {
    if (!videoUri) {
      return null;
    }

    const escapedUri = escapeHtmlAttribute(videoUri);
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
        background: #071326;
      }
      video {
        width: 100%;
        height: 100%;
        object-fit: cover;
        object-position: center center;
        filter: saturate(1.06) contrast(1.03) brightness(0.98);
        transform: scale(1.03);
      }
    </style>
  </head>
  <body>
    <video id="startup-video" autoplay muted playsinline webkit-playsinline preload="auto">
      <source src="${escapedUri}" type="video/mp4" />
    </video>
    <script>
      (function () {
        var posted = false;
        var post = function (value) {
          if (posted) {
            return;
          }
          posted = true;
          try {
            window.ReactNativeWebView && window.ReactNativeWebView.postMessage(value);
          } catch (error) {}
        };
        var video = document.getElementById('startup-video');
        if (!video) {
          post('startup-video-error');
          return;
        }
        video.addEventListener('ended', function () {
          post('startup-video-ended');
        }, { once: true });
        video.addEventListener('error', function () {
          post('startup-video-error');
        }, { once: true });
        var playAttempt = video.play && video.play();
        if (playAttempt && typeof playAttempt.catch === 'function') {
          playAttempt.catch(function () {
            post('startup-video-error');
          });
        }
      })();
    </script>
  </body>
</html>`;
  }, [videoUri]);

  return (
    <View style={styles.container}>
      {videoHtml ? (
        <WebView limitsNavigationsToAppBoundDomains={mobileAppBoundDomains}
          source={{ html: videoHtml }}
          style={styles.video}
          originWhitelist={['*']}
          scrollEnabled={false}
          bounces={false}
          javaScriptEnabled
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
          allowsFullscreenVideo={false}
          overScrollMode="never"
          pointerEvents="none"
          onMessage={event => {
            const message = event.nativeEvent.data;
            if (
              (message === 'startup-video-ended' || message === 'startup-video-error') &&
              onPlaybackComplete
            ) {
              onPlaybackComplete();
            }
          }}
        />
      ) : (
        <>
          <View style={[styles.fallbackGlow, styles.fallbackGlowPrimary]} />
          <View style={[styles.fallbackGlow, styles.fallbackGlowSecondary]} />
        </>
      )}
      <View style={styles.videoTint} pointerEvents="none" />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#071326',
    overflow: 'hidden',
    zIndex: 10,
  },
  video: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#071326',
  },
  videoTint: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(7, 19, 38, 0.1)',
  },
  fallbackGlow: {
    position: 'absolute',
    borderRadius: 999,
    opacity: 0.72,
  },
  fallbackGlowPrimary: {
    width: 320,
    height: 320,
    top: '12%',
    left: '-12%',
    backgroundColor: 'rgba(56, 189, 248, 0.22)',
  },
  fallbackGlowSecondary: {
    width: 360,
    height: 360,
    bottom: '-8%',
    right: '-18%',
    backgroundColor: 'rgba(37, 99, 235, 0.22)',
  },
});
