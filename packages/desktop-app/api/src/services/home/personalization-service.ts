import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';

import type {
  HomeBackgroundMediaType,
  HomeBackgroundPersonalization,
  HomeBackgroundProcessingHistoryEntry,
  HomeMusicPersonalization,
  HomePersonalization,
  HomePersonalizationTheme,
} from '@aglit-ai/types';
import { HOME_PERSONALIZATION_SESSION_ID, HOME_PERSONALIZATION_VERSION } from '@aglit-ai/types';
import { singleton } from 'tsyringe';

import { PathManager } from '../../utils/path-manager';
import { DEFAULT_HOME_PERSONALIZATION_SCOPE_ID } from '../../utils/home-personalization-scope';

const PERSONALIZATION_FILE_NAME = 'home-personalization.json';
const MAX_BACKGROUND_ITEMS = 60;
const MAX_BACKGROUND_HISTORY_ITEMS = 240;
const MAX_REMOVED_BACKGROUND_FINGERPRINTS = 240;
const MAX_MUSIC_ITEMS = 50;
const UTF8_BOM = '\uFEFF';
const GENERIC_AUDIO_TITLE_PATTERNS = [
  /^suno-audio(?:\s*\(\d+\))?$/i,
  /^music-\d+$/i,
  /^track(?:\s*\d+)?$/i,
  /^generated song$/i,
];

const BACKGROUND_STYLE_SIGNAL_PATTERN =
  /\b(anime|ghibli|cubist|picasso|graphic[- ]novel|comic|storybook|travel poster|paper[- ]cut|van[- ]gogh|watercolor|oil painting|pencil sketch|cyberpunk|neon|pixel[- ]art|cel[- ]shaded|caricature|poster|lantern|balloon|confetti|flower|flowers)\b/i;
const MAX_WEAK_LOCAL_BACKGROUNDS_WHEN_STRONG_EXISTS = 2;
const LEGACY_DEFAULT_HOME_SCOPE_IDS = ['root-agent', 'myra-personalization'] as const;

type HomeBackgroundPersonalizationWithCompat = HomeBackgroundPersonalization & {
  imageGenProvider?: string;
};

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

const normalizeOptionalStringArray = (
  values: readonly (string | null | undefined)[] | null | undefined,
  limit = 8
): string[] | undefined => {
  if (!Array.isArray(values)) {
    return undefined;
  }
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const nextValue = normalizeOptionalString(value ?? undefined);
    if (!nextValue) {
      continue;
    }
    const nextKey = nextValue.toLowerCase();
    if (seen.has(nextKey)) {
      continue;
    }
    seen.add(nextKey);
    normalized.push(nextValue);
    if (normalized.length >= limit) {
      break;
    }
  }
  return normalized.length > 0 ? normalized : undefined;
};

const mergeSourceTypes = (
  ...candidates: Array<readonly (string | null | undefined)[] | string | null | undefined>
): string[] | undefined => {
  const flattened: Array<string | null | undefined> = [];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      flattened.push(...candidate);
      continue;
    }
    flattened.push(candidate as string | null | undefined);
  }
  return normalizeOptionalStringArray(flattened);
};

const hasMeaningfulSourceTypes = (sourceTypes: readonly string[] | null | undefined): boolean =>
  Array.isArray(sourceTypes) &&
  sourceTypes.some(sourceType => normalizeOptionalString(sourceType)?.toLowerCase() !== 'local');

export interface PersonalizationBackgroundInputItem {
  filePath: string;
  mediaType: HomeBackgroundMediaType;
  prompt?: string;
  provider?: string;
  sourceTypes?: string[];
  imageGenProvider?: string;
  toolName?: string;
  source?: 'generated' | 'photo_edit';
  thumbnailFilePath?: string;
  locationLabel?: string;
  specialEventLabel?: string;
  originalPhotoFilePath?: string;
}

export interface PersonalizationMusicInputItem {
  filePath?: string;
  prompt?: string;
  provider?: string;
  sourceTypes?: string[];
  title?: string;
  artist?: string;
  source?: 'generated' | 'spotify' | 'mixed' | 'local';
  spotifyTrackUrl?: string;
  spotifyEmbedUrl?: string;
  albumArtFilePath?: string;
  albumArtUrl?: string;
  originalAudioFilePath?: string;
}

export interface SetHomeBackgroundsInput {
  scopeId: string;
  items: PersonalizationBackgroundInputItem[];
}

export interface SetHomeMusicInput {
  scopeId: string;
  items: PersonalizationMusicInputItem[];
}

export interface RemoveHomeBackgroundInput {
  scopeId: string;
  filePath?: string;
  assetUrl?: string;
}

export interface RemoveHomeMusicInput {
  scopeId: string;
  filePath?: string;
  assetUrl?: string;
}

export interface SetHomeThemeInput {
  scopeId: string;
  theme: HomePersonalizationTheme;
}

type StoredHomePersonalization = HomePersonalization & {
  removedBackgroundFingerprints?: string[];
};

@singleton()
export class PersonalizationService {
  private defaultScopeMigrationPromise: Promise<void> | null = null;

  async read(scopeId: string): Promise<HomePersonalization | null> {
    try {
      await this.ensureLegacyDefaultScopeMigration(scopeId);
      const filePath = this.getPersonalizationFilePath(scopeId);
      if (!fs.existsSync(filePath)) {
        return null;
      }
      const raw = stripUtf8Bom(await fsPromises.readFile(filePath, 'utf-8'));
      const parsed = JSON.parse(raw) as StoredHomePersonalization;
      return this.normalizeHomePersonalization(parsed);
    } catch (error) {
      console.warn('[PersonalizationService] Failed to read personalization:', {
        scopeId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  async getCurrentBackground(scopeId: string): Promise<HomeBackgroundPersonalization | null> {
    const current = await this.read(scopeId);
    const backgrounds = Array.isArray(current?.backgrounds) ? current.backgrounds : [];
    return backgrounds[0] ?? null;
  }

  async setHomeBackgrounds(input: SetHomeBackgroundsInput): Promise<HomePersonalization> {
    const current = ((await this.read(input.scopeId)) ??
      this.createEmptyRecord()) as StoredHomePersonalization;
    const normalizedItems = Array.isArray(input.items)
      ? input.items.slice(0, MAX_BACKGROUND_ITEMS)
      : [];

    const backgrounds = await Promise.all(
      normalizedItems.map(async (item, index) => {
        const copiedFile = await this.copyIntoHomeSession(
          input.scopeId,
          item.filePath,
          ['home', 'background'],
          `background-${index + 1}`
        );
        const copiedThumbnail = item.thumbnailFilePath
          ? await this.copyIntoHomeSession(
              input.scopeId,
              item.thumbnailFilePath,
              ['home', 'background'],
              `background-thumb-${index + 1}`
            )
          : null;
        let copiedOriginalPhoto: { filePath: string; assetUrl: string } | null = null;
        if (item.originalPhotoFilePath) {
          try {
            copiedOriginalPhoto = await this.copyIntoHomeSession(
              input.scopeId,
              item.originalPhotoFilePath,
              ['home', 'background', 'originals'],
              `background-original-${index + 1}`
            );
          } catch (error) {
            // Keep the generated background even when the source photo is cloud-backed and cannot
            // be recopied right now. We still preserve the original source path for history/dedupe.
            console.warn(
              '[PersonalizationService] Failed to copy original background photo into home session:',
              error
            );
          }
        }
        const originalPhotoStats = item.originalPhotoFilePath
          ? await fsPromises.stat(item.originalPhotoFilePath).catch(() => null)
          : null;
        const sourcePhotoFingerprint = item.originalPhotoFilePath
          ? this.createPhotoSourceFingerprint(item.originalPhotoFilePath)
          : undefined;
        const originalPhotoTimestamp =
          originalPhotoStats && Number.isFinite(originalPhotoStats.mtimeMs)
            ? new Date(originalPhotoStats.mtimeMs).toISOString()
            : undefined;
        const sourceTypes = mergeSourceTypes(
          item.sourceTypes,
          item.imageGenProvider,
          item.provider
        );

        const nextItem: HomeBackgroundPersonalization = {
          mediaType: item.mediaType,
          filePath: copiedFile.filePath,
          assetUrl: copiedFile.assetUrl,
          ...(copiedThumbnail ? { thumbnailFilePath: copiedThumbnail.filePath } : {}),
          ...(copiedThumbnail ? { thumbnailAssetUrl: copiedThumbnail.assetUrl } : {}),
          ...(item.prompt ? { prompt: item.prompt } : {}),
          ...(item.provider ? { provider: item.provider } : {}),
          ...(sourceTypes ? { sourceTypes } : {}),
          ...(item.imageGenProvider ? { imageGenProvider: item.imageGenProvider } : {}),
          ...(item.toolName ? { toolName: item.toolName } : {}),
          ...(item.locationLabel ? { locationLabel: item.locationLabel } : {}),
          ...(item.specialEventLabel ? { specialEventLabel: item.specialEventLabel } : {}),
          ...(copiedOriginalPhoto
            ? { originalPhotoFilePath: copiedOriginalPhoto.filePath }
            : item.originalPhotoFilePath
              ? { originalPhotoFilePath: item.originalPhotoFilePath }
              : {}),
          ...(copiedOriginalPhoto ? { originalPhotoAssetUrl: copiedOriginalPhoto.assetUrl } : {}),
          ...(originalPhotoTimestamp ? { originalPhotoTimestamp } : {}),
          ...(sourcePhotoFingerprint ? { sourcePhotoFingerprint } : {}),
          ...(item.source ? { source: item.source } : {}),
        };

        return nextItem;
      })
    );

    const next: StoredHomePersonalization = {
      ...current,
      version: HOME_PERSONALIZATION_VERSION,
      updatedAt: new Date().toISOString(),
      backgrounds: this.mergeBackgrounds(
        backgrounds,
        current.backgrounds,
        current.removedBackgroundFingerprints
      ),
      backgroundHistory: this.mergeBackgroundHistory(backgrounds, current.backgroundHistory),
      ...(Array.isArray(current.removedBackgroundFingerprints) &&
      current.removedBackgroundFingerprints.length > 0
        ? { removedBackgroundFingerprints: current.removedBackgroundFingerprints }
        : {}),
    };

    await this.write(input.scopeId, next);
    return next;
  }

  async setHomeMusic(input: SetHomeMusicInput): Promise<HomePersonalization> {
    const current = ((await this.read(input.scopeId)) ??
      this.createEmptyRecord()) as StoredHomePersonalization;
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
              input.scopeId,
              normalizedFilePath,
              ['home', 'music'],
              `music-${index + 1}`
            )
          : null;

        const copiedAlbumArt =
          typeof item.albumArtFilePath === 'string' && item.albumArtFilePath.trim().length > 0
            ? await this.copyIntoHomeSession(
                input.scopeId,
                item.albumArtFilePath.trim(),
                ['home', 'music', 'album-art'],
                `music-album-art-${index + 1}`
              )
            : null;
        const copiedOriginalAudio =
          typeof item.originalAudioFilePath === 'string' &&
          item.originalAudioFilePath.trim().length > 0
            ? await this.copyIntoHomeSession(
                input.scopeId,
                item.originalAudioFilePath.trim(),
                ['home', 'music', 'originals'],
                `music-original-${index + 1}`
              )
            : null;
        const sourceTypes = mergeSourceTypes(
          item.sourceTypes,
          item.provider,
          normalizedSpotifyTrackUrl ? 'spotify' : undefined
        );

        const nextItem: HomeMusicPersonalization = {
          filePath: copiedFile?.filePath ?? '',
          assetUrl: copiedFile?.assetUrl ?? '',
          ...(item.prompt ? { prompt: item.prompt } : {}),
          ...(item.provider ? { provider: item.provider } : {}),
          ...(sourceTypes ? { sourceTypes } : {}),
          ...(sanitizeMusicTitle(item.title) ? { title: sanitizeMusicTitle(item.title) } : {}),
          ...(item.artist ? { artist: item.artist } : {}),
          ...(copiedAlbumArt ? { albumArtFilePath: copiedAlbumArt.filePath } : {}),
          ...(copiedAlbumArt ? { albumArtAssetUrl: copiedAlbumArt.assetUrl } : {}),
          ...(typeof item.albumArtUrl === 'string' && item.albumArtUrl.trim().length > 0
            ? { albumArtUrl: item.albumArtUrl.trim() }
            : {}),
          ...(copiedOriginalAudio ? { originalAudioFilePath: copiedOriginalAudio.filePath } : {}),
          ...(copiedOriginalAudio ? { originalAudioAssetUrl: copiedOriginalAudio.assetUrl } : {}),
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

    const next: StoredHomePersonalization = {
      ...current,
      version: HOME_PERSONALIZATION_VERSION,
      updatedAt: new Date().toISOString(),
      music,
    };

    await this.write(input.scopeId, next);
    return next;
  }

  async removeHomeBackground(input: RemoveHomeBackgroundInput): Promise<HomePersonalization> {
    const current = ((await this.read(input.scopeId)) ??
      this.createEmptyRecord()) as StoredHomePersonalization;
    const filePath = normalizeOptionalString(input.filePath);
    const assetUrl = normalizeOptionalString(input.assetUrl);
    if (!filePath && !assetUrl) {
      throw new Error('removeHomeBackground requires filePath or assetUrl.');
    }

    const removedItems = (current.backgrounds ?? []).filter(item => {
      if (filePath && item.filePath === filePath) {
        return true;
      }
      if (assetUrl && item.assetUrl === assetUrl) {
        return true;
      }
      return false;
    });
    const backgrounds = (current.backgrounds ?? []).filter(item => !removedItems.includes(item));
    const removedFingerprints = this.mergeRemovedBackgroundFingerprints(
      removedItems
        .map(item => this.buildBackgroundProcessingFingerprint(item))
        .filter((value): value is string => typeof value === 'string' && value.length > 0),
      current.removedBackgroundFingerprints
    );

    const next: StoredHomePersonalization = {
      ...current,
      version: HOME_PERSONALIZATION_VERSION,
      updatedAt: new Date().toISOString(),
      ...(backgrounds.length > 0 ? { backgrounds } : {}),
      ...(backgrounds.length === 0 ? { backgrounds: [] } : {}),
      ...(removedFingerprints.length > 0
        ? { removedBackgroundFingerprints: removedFingerprints }
        : {}),
    };

    await this.write(input.scopeId, next);
    return next;
  }

  async removeHomeMusic(input: RemoveHomeMusicInput): Promise<HomePersonalization> {
    const current = ((await this.read(input.scopeId)) ??
      this.createEmptyRecord()) as StoredHomePersonalization;
    const filePath = normalizeOptionalString(input.filePath);
    const assetUrl = normalizeOptionalString(input.assetUrl);
    if (!filePath && !assetUrl) {
      throw new Error('removeHomeMusic requires filePath or assetUrl.');
    }

    const music = (current.music ?? []).filter(item => {
      if (filePath && item.filePath === filePath) {
        return false;
      }
      if (assetUrl && item.assetUrl === assetUrl) {
        return false;
      }
      return true;
    });

    const next: StoredHomePersonalization = {
      ...current,
      version: HOME_PERSONALIZATION_VERSION,
      updatedAt: new Date().toISOString(),
      ...(music.length > 0 ? { music } : {}),
      ...(music.length === 0 ? { music: [] } : {}),
    };

    await this.write(input.scopeId, next);
    return next;
  }

  async setHomeTheme(input: SetHomeThemeInput): Promise<HomePersonalization> {
    const current = ((await this.read(input.scopeId)) ??
      this.createEmptyRecord()) as StoredHomePersonalization;
    const next: StoredHomePersonalization = {
      ...current,
      version: HOME_PERSONALIZATION_VERSION,
      updatedAt: new Date().toISOString(),
      theme: this.normalizeTheme(input.theme),
    };

    await this.write(input.scopeId, next);
    return next;
  }

  private getScopeDir(scopeId: string): string {
    return path.join(PathManager.getUserDataPath(), 'agents', scopeId);
  }

  private getHomeSessionDir(scopeId: string): string {
    return path.join(this.getScopeDir(scopeId), 'sessions', HOME_PERSONALIZATION_SESSION_ID);
  }

  private getPersonalizationFilePath(scopeId: string): string {
    return path.join(this.getHomeSessionDir(scopeId), PERSONALIZATION_FILE_NAME);
  }

  private async ensureLegacyDefaultScopeMigration(scopeId: string): Promise<void> {
    if (scopeId !== DEFAULT_HOME_PERSONALIZATION_SCOPE_ID) {
      return;
    }

    const targetFilePath = this.getPersonalizationFilePath(scopeId);
    if (fs.existsSync(targetFilePath)) {
      return;
    }

    if (!this.defaultScopeMigrationPromise) {
      this.defaultScopeMigrationPromise = this.migrateLegacyDefaultScope(scopeId).finally(() => {
        this.defaultScopeMigrationPromise = null;
      });
    }

    await this.defaultScopeMigrationPromise;
  }

  private async migrateLegacyDefaultScope(scopeId: string): Promise<void> {
    const sourceScopeId = LEGACY_DEFAULT_HOME_SCOPE_IDS.find(candidate =>
      fs.existsSync(this.getPersonalizationFilePath(candidate))
    );
    if (!sourceScopeId) {
      return;
    }

    const sourceDir = this.getHomeSessionDir(sourceScopeId);
    const targetDir = this.getHomeSessionDir(scopeId);
    await fsPromises.mkdir(path.dirname(targetDir), { recursive: true });
    await fsPromises.cp(sourceDir, targetDir, { recursive: true, force: true });

    const targetFilePath = this.getPersonalizationFilePath(scopeId);
    const raw = stripUtf8Bom(await fsPromises.readFile(targetFilePath, 'utf-8'));
    const parsed = JSON.parse(raw) as StoredHomePersonalization;
    const migrated = this.rewriteScopeReferences(parsed, sourceScopeId, scopeId);
    await fsPromises.writeFile(targetFilePath, JSON.stringify(migrated, null, 2), 'utf-8');
  }

  private rewriteScopeReferences<T>(value: T, sourceScopeId: string, targetScopeId: string): T {
    if (typeof value === 'string') {
      const sourceAssetPrefix = `/session-assets/${encodeURIComponent(sourceScopeId)}/`;
      const targetAssetPrefix = `/session-assets/${encodeURIComponent(targetScopeId)}/`;
      const sourcePathMarker = `${path.sep}agents${path.sep}${sourceScopeId}${path.sep}`;
      const targetPathMarker = `${path.sep}agents${path.sep}${targetScopeId}${path.sep}`;

      return value
        .split(sourceAssetPrefix)
        .join(targetAssetPrefix)
        .split(sourcePathMarker)
        .join(targetPathMarker) as T;
    }

    if (Array.isArray(value)) {
      return value.map(item =>
        this.rewriteScopeReferences(item, sourceScopeId, targetScopeId)
      ) as T;
    }

    if (value && typeof value === 'object') {
      const rewrittenEntries = Object.entries(value as Record<string, unknown>).map(
        ([key, entryValue]) => [
          key,
          this.rewriteScopeReferences(entryValue, sourceScopeId, targetScopeId),
        ]
      );
      return Object.fromEntries(rewrittenEntries) as T;
    }

    return value;
  }

  private createEmptyRecord(): StoredHomePersonalization {
    return {
      version: HOME_PERSONALIZATION_VERSION,
      updatedAt: new Date().toISOString(),
    };
  }

  private normalizeHomePersonalization(
    value: StoredHomePersonalization
  ): StoredHomePersonalization {
    const normalizedBackgrounds = Array.isArray(value?.backgrounds)
      ? value.backgrounds
          .map(item => this.normalizeBackgroundItem(item))
          .filter((item): item is HomeBackgroundPersonalization => item !== null)
      : undefined;
    const normalizedBackgroundHistory = Array.isArray(value?.backgroundHistory)
      ? value.backgroundHistory
          .map(item => this.normalizeBackgroundHistoryItem(item))
          .filter((item): item is HomeBackgroundProcessingHistoryEntry => item !== null)
      : undefined;
    const normalizedRemovedBackgroundFingerprints = Array.isArray(
      value?.removedBackgroundFingerprints
    )
      ? value.removedBackgroundFingerprints
          .map((item: string | undefined) => normalizeOptionalString(item))
          .filter((item: string | undefined): item is string => Boolean(item))
          .slice(0, MAX_REMOVED_BACKGROUND_FINGERPRINTS)
      : undefined;
    const normalizedMusic = Array.isArray(value?.music)
      ? value.music
          .map(item => this.normalizeMusicItem(item))
          .filter((item): item is HomeMusicPersonalization => item !== null)
      : undefined;
    const filteredBackgrounds = normalizedBackgrounds?.filter(item => {
      const fingerprint = this.buildBackgroundProcessingFingerprint(item);
      if (!fingerprint || !normalizedRemovedBackgroundFingerprints?.length) {
        return true;
      }
      return !normalizedRemovedBackgroundFingerprints.includes(fingerprint);
    });

    return {
      version:
        typeof value?.version === 'number' && Number.isFinite(value.version)
          ? value.version
          : HOME_PERSONALIZATION_VERSION,
      updatedAt:
        typeof value?.updatedAt === 'string' && value.updatedAt.trim().length > 0
          ? value.updatedAt
          : new Date().toISOString(),
      ...(filteredBackgrounds ? { backgrounds: filteredBackgrounds } : {}),
      ...(normalizedBackgroundHistory ? { backgroundHistory: normalizedBackgroundHistory } : {}),
      ...(normalizedRemovedBackgroundFingerprints
        ? { removedBackgroundFingerprints: normalizedRemovedBackgroundFingerprints }
        : {}),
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

    const compatibleItem = item as HomeBackgroundPersonalizationWithCompat;
    const prompt = normalizeOptionalString(item.prompt);
    const locationLabel = normalizeOptionalString(item.locationLabel);
    const specialEventLabel = normalizeOptionalString(item.specialEventLabel);
    const originalPhotoFilePath = normalizeOptionalString(item.originalPhotoFilePath);
    const originalPhotoAssetUrl = normalizeOptionalString(item.originalPhotoAssetUrl);
    const originalPhotoTimestamp = normalizeOptionalString(item.originalPhotoTimestamp);
    const sourcePhotoFingerprint = normalizeOptionalString(item.sourcePhotoFingerprint);
    const provider = normalizeOptionalString(item.provider);
    const sourceTypes = mergeSourceTypes(item.sourceTypes, item.imageGenProvider, item.provider);
    const imageGenProvider = normalizeOptionalString(compatibleItem.imageGenProvider);
    const toolName = normalizeOptionalString(item.toolName);
    const source =
      item.source === 'generated' || item.source === 'photo_edit' ? item.source : undefined;
    const thumbnailFilePath = normalizeOptionalString(item.thumbnailFilePath);
    const thumbnailAssetUrl = normalizeOptionalString(item.thumbnailAssetUrl);

    const hasMeaningfulMetadata =
      Boolean(prompt) ||
      Boolean(locationLabel) ||
      Boolean(specialEventLabel) ||
      Boolean(originalPhotoFilePath) ||
      Boolean(originalPhotoAssetUrl) ||
      Boolean(originalPhotoTimestamp) ||
      Boolean(sourcePhotoFingerprint) ||
      Boolean(source) ||
      Boolean(imageGenProvider) ||
      hasMeaningfulSourceTypes(sourceTypes) ||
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
      ...(sourceTypes ? { sourceTypes } : {}),
      ...(imageGenProvider ? { imageGenProvider } : {}),
      ...(toolName ? { toolName } : {}),
      ...(locationLabel ? { locationLabel } : {}),
      ...(specialEventLabel ? { specialEventLabel } : {}),
      ...(source ? { source } : {}),
      ...(thumbnailFilePath ? { thumbnailFilePath } : {}),
      ...(thumbnailAssetUrl ? { thumbnailAssetUrl } : {}),
      ...(originalPhotoFilePath ? { originalPhotoFilePath } : {}),
      ...(originalPhotoAssetUrl ? { originalPhotoAssetUrl } : {}),
      ...(originalPhotoTimestamp ? { originalPhotoTimestamp } : {}),
      ...(sourcePhotoFingerprint ? { sourcePhotoFingerprint } : {}),
    };
  }

  private normalizeBackgroundHistoryItem(
    item: HomeBackgroundProcessingHistoryEntry | null | undefined
  ): HomeBackgroundProcessingHistoryEntry | null {
    if (!item || typeof item !== 'object') {
      return null;
    }

    const fingerprint = normalizeOptionalString(item.fingerprint);
    const processedAt = normalizeOptionalString(item.processedAt);
    const originalPhotoFilePath = normalizeOptionalString(item.originalPhotoFilePath);
    const originalPhotoAssetUrl = normalizeOptionalString(item.originalPhotoAssetUrl);
    const originalPhotoTimestamp = normalizeOptionalString(item.originalPhotoTimestamp);
    const sourcePhotoFingerprint = normalizeOptionalString(item.sourcePhotoFingerprint);
    const prompt = normalizeOptionalString(item.prompt);
    const provider = normalizeOptionalString(item.provider);
    const sourceTypes = mergeSourceTypes(item.sourceTypes, item.imageGenProvider, item.provider);
    const imageGenProvider = normalizeOptionalString(item.imageGenProvider);
    const toolName = normalizeOptionalString(item.toolName);
    const source =
      item.source === 'generated' || item.source === 'photo_edit' ? item.source : undefined;
    const mediaType =
      item.mediaType === 'video' ? 'video' : item.mediaType === 'image' ? 'image' : null;

    if (!fingerprint || !processedAt || !mediaType) {
      return null;
    }

    return {
      fingerprint,
      processedAt,
      mediaType,
      ...(originalPhotoFilePath ? { originalPhotoFilePath } : {}),
      ...(originalPhotoAssetUrl ? { originalPhotoAssetUrl } : {}),
      ...(originalPhotoTimestamp ? { originalPhotoTimestamp } : {}),
      ...(sourcePhotoFingerprint ? { sourcePhotoFingerprint } : {}),
      ...(prompt ? { prompt } : {}),
      ...(provider ? { provider } : {}),
      ...(sourceTypes ? { sourceTypes } : {}),
      ...(imageGenProvider ? { imageGenProvider } : {}),
      ...(toolName ? { toolName } : {}),
      ...(source ? { source } : {}),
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
    const sourceTypes = mergeSourceTypes(
      item.sourceTypes,
      item.provider,
      item.source === 'spotify' || spotifyTrackUrl ? 'spotify' : undefined
    );
    const albumArtFilePath = normalizeOptionalString(item.albumArtFilePath);
    const albumArtAssetUrl = normalizeOptionalString(item.albumArtAssetUrl);
    const albumArtUrl = normalizeOptionalString(item.albumArtUrl);
    const originalAudioFilePath = normalizeOptionalString(item.originalAudioFilePath);
    const originalAudioAssetUrl = normalizeOptionalString(item.originalAudioAssetUrl);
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

    const hasPlayableAudio = Boolean(filePath) || Boolean(assetUrl) || Boolean(spotifyTrackUrl);
    const hasMeaningfulMetadata =
      Boolean(title) ||
      Boolean(prompt) ||
      Boolean(artist) ||
      Boolean(albumArtFilePath) ||
      Boolean(albumArtAssetUrl) ||
      Boolean(albumArtUrl) ||
      Boolean(originalAudioFilePath) ||
      Boolean(originalAudioAssetUrl) ||
      Boolean(spotifyTrackUrl) ||
      hasPlayableAudio;

    if (!hasMeaningfulMetadata) {
      return null;
    }

    return {
      ...(filePath ? { filePath } : { filePath: '' }),
      ...(assetUrl ? { assetUrl } : { assetUrl: '' }),
      ...(prompt ? { prompt } : {}),
      ...(provider ? { provider } : {}),
      ...(sourceTypes ? { sourceTypes } : {}),
      ...(title ? { title } : {}),
      ...(artist ? { artist } : {}),
      ...(albumArtFilePath ? { albumArtFilePath } : {}),
      ...(albumArtAssetUrl ? { albumArtAssetUrl } : {}),
      ...(albumArtUrl ? { albumArtUrl } : {}),
      ...(originalAudioFilePath ? { originalAudioFilePath } : {}),
      ...(originalAudioAssetUrl ? { originalAudioAssetUrl } : {}),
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

  private async write(scopeId: string, personalization: StoredHomePersonalization): Promise<void> {
    const filePath = this.getPersonalizationFilePath(scopeId);
    await fsPromises.mkdir(path.dirname(filePath), { recursive: true });
    await fsPromises.writeFile(filePath, JSON.stringify(personalization, null, 2), 'utf-8');
  }

  private async copyIntoHomeSession(
    scopeId: string,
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
    const targetDir = path.join(this.getHomeSessionDir(scopeId), ...subdir);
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
      assetUrl: `/session-assets/${encodeURIComponent(scopeId)}/${encodeURIComponent(HOME_PERSONALIZATION_SESSION_ID)}/${relativePath}`,
    };
  }

  private mergeBackgrounds(
    nextItems: HomeBackgroundPersonalization[],
    existingItems: HomeBackgroundPersonalization[] | undefined,
    removedFingerprints: string[] | undefined
  ): HomeBackgroundPersonalization[] {
    const merged: HomeBackgroundPersonalization[] = [];
    const seen = new Set<string>();
    const seenSourceFingerprints = new Set<string>();
    let weakLocalCount = 0;
    const removedFingerprintSet = new Set(
      (Array.isArray(removedFingerprints) ? removedFingerprints : [])
        .map(value => normalizeOptionalString(value))
        .filter((value): value is string => Boolean(value))
    );
    const candidates = [...nextItems, ...(Array.isArray(existingItems) ? existingItems : [])]
      .map((item, index) => ({
        item,
        index,
        score: this.scoreBackgroundForRetention(item),
        weakLocal: this.isWeakLocalBackground(item),
      }))
      .sort((left, right) => right.score - left.score || left.index - right.index);
    const hasStrongCandidates = candidates.some(candidate => candidate.score >= 12);

    for (const candidate of candidates) {
      const { item, weakLocal } = candidate;
      const key = [item.assetUrl, item.filePath].filter(Boolean).join('|');
      const sourceFingerprint = this.buildBackgroundProcessingFingerprint(item);
      if (sourceFingerprint && removedFingerprintSet.has(sourceFingerprint)) {
        continue;
      }
      if (!key || seen.has(key)) {
        continue;
      }
      if (sourceFingerprint && seenSourceFingerprints.has(sourceFingerprint)) {
        continue;
      }
      if (
        weakLocal &&
        hasStrongCandidates &&
        weakLocalCount >= MAX_WEAK_LOCAL_BACKGROUNDS_WHEN_STRONG_EXISTS
      ) {
        continue;
      }
      seen.add(key);
      if (sourceFingerprint) {
        seenSourceFingerprints.add(sourceFingerprint);
      }
      merged.push(item);
      if (weakLocal) {
        weakLocalCount += 1;
      }
      if (merged.length >= MAX_BACKGROUND_ITEMS) {
        break;
      }
    }

    return merged;
  }

  private mergeRemovedBackgroundFingerprints(
    nextFingerprints: string[],
    existingFingerprints: string[] | undefined
  ): string[] {
    const merged: string[] = [];
    const seen = new Set<string>();
    const candidates = [
      ...nextFingerprints,
      ...(Array.isArray(existingFingerprints) ? existingFingerprints : []),
    ];

    for (const candidate of candidates) {
      const normalized = normalizeOptionalString(candidate);
      if (!normalized || seen.has(normalized)) {
        continue;
      }
      seen.add(normalized);
      merged.push(normalized);
      if (merged.length >= MAX_REMOVED_BACKGROUND_FINGERPRINTS) {
        break;
      }
    }

    return merged;
  }

  async getBackgroundHistory(
    scopeId: string,
    options?: {
      originalPhotoFilePath?: string;
      provider?: string;
      toolName?: string;
      limit?: number;
    }
  ): Promise<HomeBackgroundProcessingHistoryEntry[]> {
    const current = await this.read(scopeId);
    const entries = Array.isArray(current?.backgroundHistory) ? current.backgroundHistory : [];
    const normalizedPhotoPath = normalizeOptionalString(
      options?.originalPhotoFilePath
    )?.toLowerCase();
    const normalizedProvider = normalizeOptionalString(options?.provider)?.toLowerCase();
    const normalizedToolName = normalizeOptionalString(options?.toolName)?.toLowerCase();
    const limit =
      typeof options?.limit === 'number' && Number.isFinite(options.limit) && options.limit > 0
        ? Math.min(Math.floor(options.limit), MAX_BACKGROUND_HISTORY_ITEMS)
        : MAX_BACKGROUND_HISTORY_ITEMS;

    return entries
      .filter(entry => {
        if (
          normalizedPhotoPath &&
          entry.originalPhotoFilePath?.trim().toLowerCase() !== normalizedPhotoPath
        ) {
          return false;
        }
        if (normalizedProvider && entry.provider?.trim().toLowerCase() !== normalizedProvider) {
          return false;
        }
        if (normalizedToolName && entry.toolName?.trim().toLowerCase() !== normalizedToolName) {
          return false;
        }
        return true;
      })
      .slice(0, limit);
  }

  private mergeBackgroundHistory(
    nextItems: HomeBackgroundPersonalization[],
    existingItems: HomeBackgroundProcessingHistoryEntry[] | undefined
  ): HomeBackgroundProcessingHistoryEntry[] {
    const merged: HomeBackgroundProcessingHistoryEntry[] = [];
    const seen = new Set<string>();
    const nextEntries = nextItems
      .map(item => this.createBackgroundHistoryEntry(item))
      .filter((item): item is HomeBackgroundProcessingHistoryEntry => item !== null);
    const candidates = [...nextEntries, ...(Array.isArray(existingItems) ? existingItems : [])];

    for (const item of candidates) {
      if (seen.has(item.fingerprint)) {
        continue;
      }
      seen.add(item.fingerprint);
      merged.push(item);
      if (merged.length >= MAX_BACKGROUND_HISTORY_ITEMS) {
        break;
      }
    }

    return merged;
  }

  private createBackgroundHistoryEntry(
    item: HomeBackgroundPersonalization
  ): HomeBackgroundProcessingHistoryEntry | null {
    const compatibleItem = item as HomeBackgroundPersonalizationWithCompat;
    const fingerprint = this.buildBackgroundProcessingFingerprint(item);
    if (!fingerprint) {
      return null;
    }
    return {
      fingerprint,
      processedAt: new Date().toISOString(),
      mediaType: item.mediaType,
      ...(item.originalPhotoFilePath ? { originalPhotoFilePath: item.originalPhotoFilePath } : {}),
      ...(item.originalPhotoAssetUrl ? { originalPhotoAssetUrl: item.originalPhotoAssetUrl } : {}),
      ...(item.originalPhotoTimestamp
        ? { originalPhotoTimestamp: item.originalPhotoTimestamp }
        : {}),
      ...(item.sourcePhotoFingerprint
        ? { sourcePhotoFingerprint: item.sourcePhotoFingerprint }
        : {}),
      ...(item.prompt ? { prompt: item.prompt } : {}),
      ...(item.provider ? { provider: item.provider } : {}),
      ...(item.sourceTypes ? { sourceTypes: item.sourceTypes } : {}),
      ...(compatibleItem.imageGenProvider
        ? { imageGenProvider: compatibleItem.imageGenProvider }
        : {}),
      ...(item.toolName ? { toolName: item.toolName } : {}),
      ...(item.source ? { source: item.source } : {}),
    };
  }

  private buildBackgroundProcessingFingerprint(
    item:
      | {
          mediaType: HomeBackgroundMediaType;
          originalPhotoFilePath?: string;
          originalPhotoAssetUrl?: string;
          sourcePhotoFingerprint?: string;
          provider?: string;
          toolName?: string;
          source?: 'generated' | 'photo_edit';
        }
      | null
      | undefined
  ): string | null {
    if (!item) {
      return null;
    }
    const sourcePath =
      normalizeOptionalString(item.sourcePhotoFingerprint) ??
      normalizeOptionalString(item.originalPhotoFilePath) ??
      normalizeOptionalString(item.originalPhotoAssetUrl);
    if (!sourcePath) {
      return null;
    }
    const providerOrTool =
      normalizeOptionalString(item.toolName) ?? normalizeOptionalString(item.provider) ?? 'unknown';
    const source =
      item.source === 'generated' || item.source === 'photo_edit' ? item.source : 'unknown';
    return [
      item.mediaType === 'video' ? 'video' : 'image',
      sourcePath.toLowerCase(),
      providerOrTool.toLowerCase(),
      source,
    ].join('|');
  }

  private createPhotoSourceFingerprint(filePath: string): string {
    return createHash('sha1').update(filePath.trim().toLowerCase()).digest('hex');
  }

  private isWeakLocalBackground(item: HomeBackgroundPersonalization): boolean {
    const compatibleItem = item as HomeBackgroundPersonalizationWithCompat;
    const provider = normalizeOptionalString(item.provider)?.toLowerCase();
    const toolName = normalizeOptionalString(item.toolName)?.toLowerCase();
    const imageGenProvider = normalizeOptionalString(compatibleItem.imageGenProvider);
    const prompt = normalizeOptionalString(item.prompt);
    const hasCustomTool =
      Boolean(toolName) && toolName !== 'p1_file' && toolName !== 'unknown' && toolName !== 'local';
    const providerLooksGenerated = Boolean(provider && provider !== 'local');
    const promptLooksStylized = Boolean(prompt && BACKGROUND_STYLE_SIGNAL_PATTERN.test(prompt));
    return !providerLooksGenerated && !hasCustomTool && !imageGenProvider && !promptLooksStylized;
  }

  private scoreBackgroundForRetention(item: HomeBackgroundPersonalization): number {
    const compatibleItem = item as HomeBackgroundPersonalizationWithCompat;
    const provider = normalizeOptionalString(item.provider)?.toLowerCase();
    const toolName = normalizeOptionalString(item.toolName)?.toLowerCase();
    const imageGenProvider = normalizeOptionalString(compatibleItem.imageGenProvider);
    const prompt = normalizeOptionalString(item.prompt);

    let score = 0;
    if (item.mediaType === 'video') {
      score += 14;
    }
    if (imageGenProvider) {
      score += 12;
    }
    if (provider && provider !== 'local') {
      score += 10;
    }
    if (toolName && toolName !== 'p1_file') {
      score += 8;
    }
    if (item.source === 'generated') {
      score += 6;
    }
    if (prompt && BACKGROUND_STYLE_SIGNAL_PATTERN.test(prompt)) {
      score += 5;
    }
    if (normalizeOptionalString(item.specialEventLabel)) {
      score += 2;
    }
    if (normalizeOptionalString(item.locationLabel)) {
      score += 1;
    }
    if (this.isWeakLocalBackground(item)) {
      score -= 8;
    }
    return score;
  }
}

function stripUtf8Bom(value: string): string {
  return value.startsWith(UTF8_BOM) ? value.slice(1) : value;
}
