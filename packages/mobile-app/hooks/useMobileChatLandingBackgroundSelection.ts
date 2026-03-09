import { useMemo } from 'react';

export function useMobileChatLandingBackgroundSelection(props: any) {
  const {
    chatLandingPersonalization,
    defaultChatLandingBackgroundPersonalization,
    selectedChatLandingAglitKind,
    resolveChatLandingRenderableAssetUrl,
  } = props;

  return useMemo(() => {
    const activeBackgrounds = chatLandingPersonalization?.backgrounds ?? [];
    const sourcePersonalization =
      selectedChatLandingAglitKind === 'default'
        ? activeBackgrounds.length > 0
          ? chatLandingPersonalization
          : defaultChatLandingBackgroundPersonalization
        : chatLandingPersonalization;

    if (!sourcePersonalization) {
      return null;
    }

    return {
      ...sourcePersonalization,
      backgrounds: (sourcePersonalization.backgrounds ?? [])
        .map((background: any) => ({
          ...background,
          assetUrl: resolveChatLandingRenderableAssetUrl(background.assetUrl) ?? '',
          thumbnailAssetUrl: resolveChatLandingRenderableAssetUrl(background.thumbnailAssetUrl),
          originalPhotoAssetUrl: resolveChatLandingRenderableAssetUrl(
            background.originalPhotoAssetUrl
          ),
        }))
        .filter((background: any) => background.assetUrl.trim().length > 0),
      music: (sourcePersonalization.music ?? []).map((track: any) => ({
        ...track,
        assetUrl: resolveChatLandingRenderableAssetUrl(track.assetUrl),
        filePath: resolveChatLandingRenderableAssetUrl(track.filePath) ?? track.filePath,
        albumArtAssetUrl: resolveChatLandingRenderableAssetUrl(track.albumArtAssetUrl),
        albumArtUrl: resolveChatLandingRenderableAssetUrl(track.albumArtUrl),
        originalAudioAssetUrl: resolveChatLandingRenderableAssetUrl(track.originalAudioAssetUrl),
        originalAudioFilePath:
          resolveChatLandingRenderableAssetUrl(track.originalAudioFilePath) ??
          track.originalAudioFilePath,
      })),
    };
  }, [
    chatLandingPersonalization,
    defaultChatLandingBackgroundPersonalization,
    resolveChatLandingRenderableAssetUrl,
    selectedChatLandingAglitKind,
  ]);
}
