import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as path from 'path';

import type {
  HomeBackgroundMediaType,
  HomeBackgroundPersonalization,
  HomeMusicPersonalization,
  HomePersonalization,
  HomePersonalizationTheme,
} from '@aglit-ai/types';
import { HOME_PERSONALIZATION_SESSION_ID, HOME_PERSONALIZATION_VERSION } from '@aglit-ai/types';
import { singleton } from 'tsyringe';

import { PathManager } from '../../utils/path-manager';

const PERSONALIZATION_FILE_NAME = 'home-personalization.json';
const MAX_BACKGROUND_ITEMS = 20;
const MAX_MUSIC_ITEMS = 50;
const UTF8_BOM = '\uFEFF';
const GENERIC_AUDIO_TITLE_PATTERNS = [
  /^suno-audio(?:\s*\(\d+\))?$/i,
  /^music-\d+$/i,
  /^track(?:\s*\d+)?$/i,
  /^generated song$/i,
];

const sanitizeMusicTitle = (value: string | undefined): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  return GENERIC_AUDIO_TITLE_PATTERNS.some(pattern => pattern.test(trimmed)) ? undefined : trimmed;
};

const normalizeOptionalString = (value: string | undefined): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed || undefined;
};

export interface PersonalizationBackgroundInputItem {
  filePath: string;
  mediaType: HomeBackgroundMediaType;
  prompt?: string;
  provider?: string;
  source?: 'generated' | 'photo_edit';
  thumbnailFilePath?: string;
  locationLabel?: string;
  originalPhotoFilePath?: string;
}

export interface PersonalizationMusicInputItem {
  filePath?: string;
  prompt?: string;
  provider?: string;
  title?: string;
  artist?: string;
  source?: 'generated' | 'spotify' | 'mixed' | 'local';
  spotifyTrackUrl?: string;
  spotifyEmbedUrl?: string;
  albumArtFilePath?: string;
  albumArtUrl?: string;
}

export interface SetHomeBackgroundsInput {
  agentId: string;
  items: PersonalizationBackgroundInputItem[];
}

export interface SetHomeMusicInput {
  agentId: string;
  items: PersonalizationMusicInputItem[];
}

export interface SetHomeThemeInput {
  agentId: string;
  theme: HomePersonalizationTheme;
}

@singleton()
export class PersonalizationService {
  async read(agentId: string): Promise<HomePersonalization | null> {
    try {
      const filePath = this.getPersonalizationFilePath(agentId);
      if (!fs.existsSync(filePath)) {
        return null;
      }
      const raw = stripUtf8Bom(await fsPromises.readFile(filePath, 'utf-8'));
      const parsed = JSON.parse(raw) as HomePersonalization;
      return this.normalizeHomePersonalization(parsed);
    } catch (error) {
      console.warn('[PersonalizationService] Failed to read personalization:', {
        agentId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  async setHomeBackgrounds(input: SetHomeBackgroundsInput): Promise<HomePersonalization> {
    const current = (await this.read(input.agentId)) ?? this.createEmptyRecord();
    const normalizedItems = Array.isArray(input.items)
      ? input.items.slice(0, MAX_BACKGROUND_ITEMS)
      : [];

    const backgrounds = await Promise.all(
      normalizedItems.map(async (item, index) => {
        const copiedFile = await this.copyIntoHomeSession(
          input.agentId,
          item.filePath,
          ['home', 'background'],
          `background-${index + 1}`
        );
        const copiedThumbnail = item.thumbnailFilePath
          ? await this.copyIntoHomeSession(
              input.agentId,
              item.thumbnailFilePath,
              ['home', 'background'],
              `background-thumb-${index + 1}`
            )
          : null;
        const copiedOriginalPhoto = item.originalPhotoFilePath
          ? await this.copyIntoHomeSession(
              input.agentId,
              item.originalPhotoFilePath,
              ['home', 'background', 'originals'],
              `background-original-${index + 1}`
            )
          : null;

        const nextItem: HomeBackgroundPersonalization = {
          mediaType: item.mediaType,
          filePath: copiedFile.filePath,
          assetUrl: copiedFile.assetUrl,
          ...(copiedThumbnail ? { thumbnailFilePath: copiedThumbnail.filePath } : {}),
          ...(copiedThumbnail ? { thumbnailAssetUrl: copiedThumbnail.assetUrl } : {}),
          ...(item.prompt ? { prompt: item.prompt } : {}),
          ...(item.provider ? { provider: item.provider } : {}),
          ...(item.locationLabel ? { locationLabel: item.locationLabel } : {}),
          ...(copiedOriginalPhoto ? { originalPhotoFilePath: copiedOriginalPhoto.filePath } : {}),
          ...(copiedOriginalPhoto ? { originalPhotoAssetUrl: copiedOriginalPhoto.assetUrl } : {}),
          ...(item.source ? { source: item.source } : {}),
        };

        return nextItem;
      })
    );

    const next: HomePersonalization = {
      ...current,
      version: HOME_PERSONALIZATION_VERSION,
      updatedAt: new Date().toISOString(),
      backgrounds,
    };

    await this.write(input.agentId, next);
    return next;
  }

  async setHomeMusic(input: SetHomeMusicInput): Promise<HomePersonalization> {
    const current = (await this.read(input.agentId)) ?? this.createEmptyRecord();
    const normalizedItems = Array.isArray(input.items) ? input.items.slice(0, MAX_MUSIC_ITEMS) : [];

    const music = await Promise.all(
      normalizedItems.map(async (item, index) => {
        const normalizedFilePath =
          typeof item.filePath === 'string' && item.filePath.trim().length > 0
            ? item.filePath.trim()
            : '';
        const normalizedSpotifyTrackUrl = this.normalizeSpotifyTrackUrl(item.spotifyTrackUrl);
        const normalizedSpotifyEmbedUrl =
          (typeof item.spotifyEmbedUrl === 'string' && item.spotifyEmbedUrl.trim().length > 0
            ? item.spotifyEmbedUrl.trim()
            : null) ?? this.toSpotifyEmbedUrl(normalizedSpotifyTrackUrl);

        if (!normalizedFilePath && !normalizedSpotifyTrackUrl) {
          throw new Error(
            'Each music item requires either filePath (downloaded audio) or spotifyTrackUrl.'
          );
        }

        const copiedFile = normalizedFilePath
          ? await this.copyIntoHomeSession(
              input.agentId,
              normalizedFilePath,
              ['home', 'music'],
              `music-${index + 1}`
            )
          : null;

        const copiedAlbumArt =
          typeof item.albumArtFilePath === 'string' && item.albumArtFilePath.trim().length > 0
            ? await this.copyIntoHomeSession(
                input.agentId,
                item.albumArtFilePath.trim(),
                ['home', 'music', 'album-art'],
                `music-album-art-${index + 1}`
              )
            : null;

        const nextItem: HomeMusicPersonalization = {
          filePath: copiedFile?.filePath ?? '',
          assetUrl: copiedFile?.assetUrl ?? '',
          ...(item.prompt ? { prompt: item.prompt } : {}),
          ...(item.provider ? { provider: item.provider } : {}),
          ...(sanitizeMusicTitle(item.title) ? { title: sanitizeMusicTitle(item.title) } : {}),
          ...(item.artist ? { artist: item.artist } : {}),
          ...(copiedAlbumArt ? { albumArtFilePath: copiedAlbumArt.filePath } : {}),
          ...(copiedAlbumArt ? { albumArtAssetUrl: copiedAlbumArt.assetUrl } : {}),
          ...(typeof item.albumArtUrl === 'string' && item.albumArtUrl.trim().length > 0
            ? { albumArtUrl: item.albumArtUrl.trim() }
            : {}),
          ...(normalizedSpotifyTrackUrl ? { spotifyTrackUrl: normalizedSpotifyTrackUrl } : {}),
          ...(normalizedSpotifyEmbedUrl ? { spotifyEmbedUrl: normalizedSpotifyEmbedUrl } : {}),
          ...(item.source
            ? { source: item.source }
            : normalizedSpotifyTrackUrl
              ? { source: 'spotify' as const }
              : {}),
        };

        return nextItem;
      })
    );

    const next: HomePersonalization = {
      ...current,
      version: HOME_PERSONALIZATION_VERSION,
      updatedAt: new Date().toISOString(),
      music,
    };

    await this.write(input.agentId, next);
    return next;
  }

  async setHomeTheme(input: SetHomeThemeInput): Promise<HomePersonalization> {
    const current = (await this.read(input.agentId)) ?? this.createEmptyRecord();
    const next: HomePersonalization = {
      ...current,
      version: HOME_PERSONALIZATION_VERSION,
      updatedAt: new Date().toISOString(),
      theme: this.normalizeTheme(input.theme),
    };

    await this.write(input.agentId, next);
    return next;
  }

  private getAgentDir(agentId: string): string {
    return path.join(PathManager.getUserDataPath(), 'agents', agentId);
  }

  private getHomeSessionDir(agentId: string): string {
    return path.join(this.getAgentDir(agentId), 'sessions', HOME_PERSONALIZATION_SESSION_ID);
  }

  private getPersonalizationFilePath(agentId: string): string {
    return path.join(this.getHomeSessionDir(agentId), PERSONALIZATION_FILE_NAME);
  }

  private createEmptyRecord(): HomePersonalization {
    return {
      version: HOME_PERSONALIZATION_VERSION,
      updatedAt: new Date().toISOString(),
    };
  }

  private normalizeHomePersonalization(value: HomePersonalization): HomePersonalization {
    const normalizedBackgrounds = Array.isArray(value?.backgrounds)
      ? value.backgrounds
          .map(item => this.normalizeBackgroundItem(item))
          .filter((item): item is HomeBackgroundPersonalization => item !== null)
      : undefined;
    const normalizedMusic = Array.isArray(value?.music)
      ? value.music
          .map(item => this.normalizeMusicItem(item))
          .filter((item): item is HomeMusicPersonalization => item !== null)
      : undefined;

    return {
      version:
        typeof value?.version === 'number' && Number.isFinite(value.version)
          ? value.version
          : HOME_PERSONALIZATION_VERSION,
      updatedAt:
        typeof value?.updatedAt === 'string' && value.updatedAt.trim().length > 0
          ? value.updatedAt
          : new Date().toISOString(),
      ...(normalizedBackgrounds ? { backgrounds: normalizedBackgrounds } : {}),
      ...(normalizedMusic ? { music: normalizedMusic } : {}),
      ...(value?.theme ? { theme: this.normalizeTheme(value.theme) } : {}),
    };
  }

  private normalizeBackgroundItem(
    item: HomeBackgroundPersonalization | null | undefined
  ): HomeBackgroundPersonalization | null {
    if (!item || typeof item !== 'object') {
      return null;
    }

    const assetUrl = normalizeOptionalString(item.assetUrl);
    const filePath = normalizeOptionalString(item.filePath);
    if (!assetUrl && !filePath) {
      return null;
    }

    const prompt = normalizeOptionalString(item.prompt);
    const locationLabel = normalizeOptionalString(item.locationLabel);
    const originalPhotoFilePath = normalizeOptionalString(item.originalPhotoFilePath);
    const originalPhotoAssetUrl = normalizeOptionalString(item.originalPhotoAssetUrl);
    const provider = normalizeOptionalString(item.provider);
    const source =
      item.source === 'generated' || item.source === 'photo_edit' ? item.source : undefined;
    const thumbnailFilePath = normalizeOptionalString(item.thumbnailFilePath);
    const thumbnailAssetUrl = normalizeOptionalString(item.thumbnailAssetUrl);

    const hasMeaningfulMetadata =
      Boolean(prompt) ||
      Boolean(locationLabel) ||
      Boolean(originalPhotoFilePath) ||
      Boolean(originalPhotoAssetUrl) ||
      Boolean(source) ||
      (Boolean(provider) && provider?.toLowerCase() !== 'local');

    if (!hasMeaningfulMetadata) {
      return null;
    }

    return {
      ...item,
      ...(filePath ? { filePath } : {}),
      ...(assetUrl ? { assetUrl } : {}),
      ...(prompt ? { prompt } : {}),
      ...(provider ? { provider } : {}),
      ...(locationLabel ? { locationLabel } : {}),
      ...(source ? { source } : {}),
      ...(thumbnailFilePath ? { thumbnailFilePath } : {}),
      ...(thumbnailAssetUrl ? { thumbnailAssetUrl } : {}),
      ...(originalPhotoFilePath ? { originalPhotoFilePath } : {}),
      ...(originalPhotoAssetUrl ? { originalPhotoAssetUrl } : {}),
    };
  }

  private normalizeMusicItem(
    item: HomeMusicPersonalization | null | undefined
  ): HomeMusicPersonalization | null {
    if (!item || typeof item !== 'object') {
      return null;
    }

    const filePath = normalizeOptionalString(item.filePath);
    const assetUrl = normalizeOptionalString(item.assetUrl);
    const spotifyTrackUrl = this.normalizeSpotifyTrackUrl(item.spotifyTrackUrl);
    const spotifyEmbedUrl =
      normalizeOptionalString(item.spotifyEmbedUrl) ?? this.toSpotifyEmbedUrl(spotifyTrackUrl);
    const title = sanitizeMusicTitle(item.title);
    const prompt = normalizeOptionalString(item.prompt);
    const artist = normalizeOptionalString(item.artist);
    const provider = normalizeOptionalString(item.provider);
    const albumArtFilePath = normalizeOptionalString(item.albumArtFilePath);
    const albumArtAssetUrl = normalizeOptionalString(item.albumArtAssetUrl);
    const albumArtUrl = normalizeOptionalString(item.albumArtUrl);
    const source =
      item.source === 'generated' ||
      item.source === 'spotify' ||
      item.source === 'mixed' ||
      item.source === 'local'
        ? item.source
        : undefined;

    if (!filePath && !spotifyTrackUrl) {
      return null;
    }

    const hasMeaningfulMetadata =
      Boolean(title) ||
      Boolean(prompt) ||
      Boolean(artist) ||
      Boolean(albumArtFilePath) ||
      Boolean(albumArtAssetUrl) ||
      Boolean(albumArtUrl) ||
      Boolean(spotifyTrackUrl);

    if (!hasMeaningfulMetadata) {
      return null;
    }

    return {
      ...item,
      ...(filePath ? { filePath } : { filePath: '' }),
      ...(assetUrl ? { assetUrl } : { assetUrl: '' }),
      ...(prompt ? { prompt } : {}),
      ...(provider ? { provider } : {}),
      ...(title ? { title } : {}),
      ...(artist ? { artist } : {}),
      ...(albumArtFilePath ? { albumArtFilePath } : {}),
      ...(albumArtAssetUrl ? { albumArtAssetUrl } : {}),
      ...(albumArtUrl ? { albumArtUrl } : {}),
      ...(spotifyTrackUrl ? { spotifyTrackUrl } : {}),
      ...(spotifyEmbedUrl ? { spotifyEmbedUrl } : {}),
      ...(source ? { source } : {}),
    };
  }

  private normalizeTheme(theme: HomePersonalizationTheme): HomePersonalizationTheme {
    const next: HomePersonalizationTheme = {};
    if (Array.isArray(theme.accentGradient)) {
      const accentGradient = theme.accentGradient
        .map(value => (typeof value === 'string' ? value.trim() : ''))
        .filter(Boolean)
        .slice(0, 6);
      if (accentGradient.length >= 2) {
        next.accentGradient = accentGradient;
      }
    }
    if (Array.isArray(theme.buttonGradient)) {
      const buttonGradient = theme.buttonGradient
        .map(value => (typeof value === 'string' ? value.trim() : ''))
        .filter(Boolean)
        .slice(0, 6);
      if (buttonGradient.length >= 2) {
        next.buttonGradient = buttonGradient;
      }
    }
    if (typeof theme.surfaceTint === 'string' && theme.surfaceTint.trim()) {
      next.surfaceTint = theme.surfaceTint.trim();
    }
    if (typeof theme.borderColor === 'string' && theme.borderColor.trim()) {
      next.borderColor = theme.borderColor.trim();
    }
    if (typeof theme.titleColor === 'string' && theme.titleColor.trim()) {
      next.titleColor = theme.titleColor.trim();
    }
    if (typeof theme.subtitleColor === 'string' && theme.subtitleColor.trim()) {
      next.subtitleColor = theme.subtitleColor.trim();
    }
    if (typeof theme.composerBackground === 'string' && theme.composerBackground.trim()) {
      next.composerBackground = theme.composerBackground.trim();
    }
    if (typeof theme.composerBorderColor === 'string' && theme.composerBorderColor.trim()) {
      next.composerBorderColor = theme.composerBorderColor.trim();
    }
    if (typeof theme.titleFontFamily === 'string' && theme.titleFontFamily.trim()) {
      next.titleFontFamily = theme.titleFontFamily.trim();
    }
    if (typeof theme.bodyFontFamily === 'string' && theme.bodyFontFamily.trim()) {
      next.bodyFontFamily = theme.bodyFontFamily.trim();
    }
    if (
      theme.accentPreset === 'blue-sky' ||
      theme.accentPreset === 'ocean-mint' ||
      theme.accentPreset === 'sunrise'
    ) {
      next.accentPreset = theme.accentPreset;
    }
    if (
      theme.tintPreset === 'blue' ||
      theme.tintPreset === 'amber' ||
      theme.tintPreset === 'rose' ||
      theme.tintPreset === 'emerald'
    ) {
      next.tintPreset = theme.tintPreset;
    }
    if (
      theme.titleFont === 'default' ||
      theme.titleFont === 'script' ||
      theme.titleFont === 'sans'
    ) {
      next.titleFont = theme.titleFont;
    }
    if (theme.bodyFont === 'default' || theme.bodyFont === 'script' || theme.bodyFont === 'sans') {
      next.bodyFont = theme.bodyFont;
    }
    return next;
  }

  private normalizeSpotifyTrackUrl(rawValue?: string): string | undefined {
    if (typeof rawValue !== 'string') {
      return undefined;
    }
    const value = rawValue.trim();
    if (!value) {
      return undefined;
    }
    const trackId = this.extractSpotifyTrackId(value);
    return trackId ? `https://open.spotify.com/track/${trackId}` : value;
  }

  private toSpotifyEmbedUrl(rawValue?: string): string | undefined {
    if (typeof rawValue !== 'string' || rawValue.trim().length === 0) {
      return undefined;
    }
    const trackId = this.extractSpotifyTrackId(rawValue);
    if (!trackId) {
      return undefined;
    }
    return `https://open.spotify.com/embed/track/${trackId}?utm_source=generator`;
  }

  private extractSpotifyTrackId(rawValue: string): string | undefined {
    const trimmed = rawValue.trim();
    if (!trimmed) {
      return undefined;
    }

    const uriMatch = /^spotify:track:([A-Za-z0-9]+)$/i.exec(trimmed);
    if (uriMatch?.[1]) {
      return uriMatch[1];
    }

    const pathMatch = /open\.spotify\.com\/track\/([A-Za-z0-9]+)/i.exec(trimmed);
    if (pathMatch?.[1]) {
      return pathMatch[1];
    }

    return undefined;
  }

  private async write(agentId: string, personalization: HomePersonalization): Promise<void> {
    const filePath = this.getPersonalizationFilePath(agentId);
    await fsPromises.mkdir(path.dirname(filePath), { recursive: true });
    await fsPromises.writeFile(filePath, JSON.stringify(personalization, null, 2), 'utf-8');
  }

  private async copyIntoHomeSession(
    agentId: string,
    sourceFilePath: string,
    subdir: string[],
    prefix: string
  ): Promise<{ filePath: string; assetUrl: string }> {
    const normalizedSource = sourceFilePath.trim();
    if (!normalizedSource) {
      throw new Error(`${prefix} filePath is required.`);
    }

    const sourceStats = await fsPromises.stat(normalizedSource).catch(() => null);
    if (!sourceStats?.isFile()) {
      throw new Error(`File not found: ${normalizedSource}`);
    }

    try {
      const handle = await fsPromises.open(normalizedSource, 'r');
      try {
        const probe = Buffer.alloc(1);
        await handle.read(probe, 0, 1, 0);
      } finally {
        await handle.close();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/cloud file provider is not running/i.test(message)) {
        throw new Error(
          `File is not currently readable because the Windows cloud file provider is not running: ${normalizedSource}`
        );
      }
      throw new Error(`File is not readable: ${normalizedSource} (${message})`);
    }

    const ext = path.extname(normalizedSource) || '';
    const targetDir = path.join(this.getHomeSessionDir(agentId), ...subdir);
    await fsPromises.mkdir(targetDir, { recursive: true });
    const fileName = `${prefix}-${Date.now()}${ext}`;
    const targetFilePath = path.join(targetDir, fileName);
    try {
      await fsPromises.copyFile(normalizedSource, targetFilePath);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/cloud file provider is not running/i.test(message)) {
        throw new Error(
          `File became unreadable during copy because the Windows cloud file provider is not running: ${normalizedSource}`
        );
      }
      throw error;
    }

    const relativePath = [...subdir, fileName]
      .map(segment => encodeURIComponent(segment))
      .join('/');
    return {
      filePath: targetFilePath,
      assetUrl: `/session-assets/${encodeURIComponent(agentId)}/${encodeURIComponent(HOME_PERSONALIZATION_SESSION_ID)}/${relativePath}`,
    };
  }
}

function stripUtf8Bom(value: string): string {
  return value.startsWith(UTF8_BOM) ? value.slice(1) : value;
}
