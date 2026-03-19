import { CallToolResult } from '@aglit-ai/types';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { BaseAppleTool } from '../base-apple-tool';
import { AppleScriptContext, AppleScriptResult } from '../types';
import { EXECUTION_TIMEOUTS } from '../constants';
import { sampleRandomPhotos } from '../../shared/random-photo-sampler';

/**
 * Tool for managing photos via macOS Photos app
 */
export class PhotosTool extends BaseAppleTool {
  get id(): string {
    return 'office_app_photos';
  }

  get name(): string {
    return 'office_app_photos';
  }

  get displayName(): string {
    return 'Photos';
  }

  get description(): string {
    return 'Search and manage photos. Search by keywords, dates, or organize in albums.';
  }

  get shortDescription(): string {
    return 'Browse and manage photos';
  }

  get categories(): string[] {
    return ['Apple'];
  }

  get providerId(): string {
    return 'apple';
  }

  get requiredAppleBundleId(): string | undefined {
    return 'Photos';
  }

  get desktopAppleBundleId(): string | undefined {
    return 'com.apple.Photos';
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const {
        action,
        query,
        album_name,
        photo_name,
        date_range = 'this_month',
        export_path,
        sort,
        thumbnails,
        limit = 20,
        include_asset_url,
        asset_mode,
        discovery_max_directories,
        discovery_max_candidates,
        thumbnail_max_size,
        thumbnail_quality,
      } = args;

      if (!action) {
        return this.formatErrorResult('Action is required');
      }

      switch (action) {
        case 'list':
          return await this.listPhotos({
            sort,
            thumbnails,
            limit,
            includeAssetUrl: include_asset_url,
            assetMode: asset_mode,
            discoveryMaxDirectories: discovery_max_directories,
            discoveryMaxCandidates: discovery_max_candidates,
            thumbnailMaxSize: thumbnail_max_size,
            thumbnailQuality: thumbnail_quality,
          });
        case 'search':
        case 'search_photos':
          return await this.searchPhotos(query, date_range, limit);
        case 'list_albums':
          return await this.listAlbums();
        case 'create_album':
          return await this.createAlbum(album_name);
        case 'add_to_album':
          return await this.addPhotoToAlbum(photo_name, album_name);
        case 'get_recent_photos':
          return await this.getRecentPhotos(limit);
        case 'get_random_photos':
          return await this.getRandomPhotos({
            limit,
            thumbnails: false,
            includeAssetUrl: include_asset_url,
            assetMode: asset_mode,
            discoveryMaxDirectories: discovery_max_directories,
            discoveryMaxCandidates: discovery_max_candidates,
            thumbnailMaxSize: thumbnail_max_size,
            thumbnailQuality: thumbnail_quality,
          });
        case 'get_random_photos_thumbnails':
          return await this.getRandomPhotos({
            limit,
            thumbnails: true,
            includeAssetUrl: include_asset_url,
            assetMode: asset_mode,
            discoveryMaxDirectories: discovery_max_directories,
            discoveryMaxCandidates: discovery_max_candidates,
            thumbnailMaxSize: thumbnail_max_size,
            thumbnailQuality: thumbnail_quality,
          });
        case 'export_photo':
          return await this.exportPhoto(photo_name, export_path);
        case 'get_photo_info':
          return await this.getPhotoInfo(photo_name);
        default:
          return this.formatErrorResult(`Unknown action: ${action}`);
      }
    } catch (error: any) {
      console.error(`❌ [PhotosTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to execute photos operation');
    }
  }

  private async searchPhotos(
    query: string,
    dateRange: string,
    limit: number
  ): Promise<CallToolResult> {
    if (!query || query.trim().length === 0) {
      return this.formatErrorResult('Search query is required for search_photos action');
    }

    const normalizedQuery = query.trim();
    const escapedQuery = this.escapeAppleScriptString(normalizedQuery);
    const safeLimit = Math.max(1, Math.min(limit, 100));
    const dateFilter = this.getDateRangeScript(dateRange);
    const useDateFilter = dateRange !== 'all';
    const searchTerms = this.buildNativeSearchTerms(normalizedQuery);
    const escapedSearchTerms = searchTerms
      .map(term => `"${this.escapeAppleScriptString(term)}"`)
      .join(', ');

    const script = `
      tell application "Photos"
        ${dateFilter}
        set searchTerms to {${escapedSearchTerms}}
        set searchResults to {}
        set seenIds to {}
        set resultCount to 0

        repeat with searchTerm in searchTerms
          if resultCount >= ${safeLimit} then exit repeat
          set matchedItems to search for (searchTerm as string)
          repeat with currentPhoto in matchedItems
            if resultCount >= ${safeLimit} then exit repeat

            try
              set photoDate to date of currentPhoto
              set matchesDate to true
              if ${useDateFilter} then
                if photoDate < startDate or photoDate > endDate then
                  set matchesDate to false
                end if
              end if

              if matchesDate then
                set photoName to ""
                try
                  set photoName to name of currentPhoto
                end try

                set photoFilename to ""
                try
                  set photoFilename to filename of currentPhoto
                end try

                set photoDescription to ""
                try
                  set photoDescription to description of currentPhoto
                end try

                set keywordText to ""
                try
                  set photoKeywords to keywords of currentPhoto
                  if photoKeywords is not {} then
                    set keywordText to (photoKeywords as string)
                  end if
                end try

                set photoId to id of currentPhoto
                if seenIds does not contain photoId then
                  set end of seenIds to photoId
                  set resultCount to resultCount + 1

                  set displayName to photoName
                  if displayName is missing value or displayName is "" then
                    if photoFilename is not missing value and photoFilename is not "" then
                      set displayName to photoFilename
                    else
                      set displayName to "Untitled"
                    end if
                  end if

                  set photoInfo to displayName & " (" & (photoDate as string) & ")"
                  if keywordText is not "" then
                    set photoInfo to photoInfo & " [Keywords: " & keywordText & "]"
                  end if
                  set end of searchResults to photoInfo & " [Match: native search '" & (searchTerm as string) & "']"
                end if
              end if
            on error
              -- Skip photos that can't be processed
            end try
          end repeat
        end repeat

        if searchResults is {} then
          return "No photos found matching: ${escapedQuery}"
        else
          return "Found " & (count of searchResults) & " photos matching '${escapedQuery}' (native search):" & return & (searchResults as string)
        end if
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT * 2,
    };
    const result = await this.executeAppleScriptWithTimeoutRetry(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to search photos');
    }

    return this.formatSuccessResult(`**Photo Search Results**\n\n${result.output}`);
  }

  private buildNativeSearchTerms(query: string): string[] {
    const normalized = String(query || '').trim();
    if (!normalized) {
      return [];
    }

    const terms: string[] = [normalized];
    const tokenPattern = /[,\s]+/;
    const rawTokens = normalized.split(tokenPattern).map(token => token.trim());
    const seen = new Set<string>([normalized.toLowerCase()]);

    for (const token of rawTokens) {
      if (token.length < 2) {
        continue;
      }
      const key = token.toLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      terms.push(token);
      if (terms.length >= 8) {
        break;
      }
    }

    return terms;
  }

  private async listAlbums(): Promise<CallToolResult> {
    const script = `
      tell application "Photos"
        set albumsList to albums
        set albumsCount to count of albumsList

        if albumsCount is 0 then
          return "No albums found"
        end if

        set resultList to {}

        repeat with i from 1 to albumsCount
          try
            set currentAlbum to item i of albumsList
            set albumName to name of currentAlbum
            set photosCount to count of media items of currentAlbum

            set albumInfo to (i as string) & ". " & albumName & " (" & photosCount & " photos)"
            set end of resultList to albumInfo
          on error
            -- Skip albums that can't be accessed
          end try
        end repeat

        return "📁 Available albums (" & (count of resultList) & " total):\\n" & (resultList as string)
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT,
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to list albums');
    }

    return this.formatSuccessResult(`📁 **Available Albums**\n\n${result.output}`);
  }

  private async createAlbum(albumName: string): Promise<CallToolResult> {
    if (!albumName) {
      return this.formatErrorResult('Album name is required for create_album action');
    }

    const script = `
      tell application "Photos"
        try
          set newAlbum to make new album with properties {name:"${this.escapeAppleScriptString(albumName)}"}
          return "Album created: " & name of newAlbum
        on error errorMessage
          return "Error creating album: " & errorMessage
        end try
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT,
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to create album');
    }

    return this.formatSuccessResult(`📁 **Album Created**\n\n${result.output}`);
  }

  private async addPhotoToAlbum(photoName: string, albumName: string): Promise<CallToolResult> {
    if (!photoName || !albumName) {
      return this.formatErrorResult(
        'Photo name and album name are required for add_to_album action'
      );
    }

    const script = `
      tell application "Photos"
        try
          set targetAlbum to album "${this.escapeAppleScriptString(albumName)}"
        on error
          return "Album not found: ${this.escapeAppleScriptString(albumName)}"
        end try

        set allPhotos to media items
        set photoFound to false

        repeat with currentPhoto in allPhotos
          try
            if name of currentPhoto is "${this.escapeAppleScriptString(photoName)}" then
              set photoFound to true
              add currentPhoto to targetAlbum
              return "Photo added to album: ${this.escapeAppleScriptString(photoName)} → ${this.escapeAppleScriptString(albumName)}"
            end if
          on error
            -- Skip photos that can't be processed
          end try
        end repeat

        if not photoFound then
          return "Photo not found: ${this.escapeAppleScriptString(photoName)}"
        end if
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT,
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to add photo to album');
    }

    return this.formatSuccessResult(`✅ **Photo Added to Album**\n\n${result.output}`);
  }

  private async getRecentPhotos(limit: number): Promise<CallToolResult> {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    const sampledRecent = await sampleRandomPhotos({
      count: safeLimit,
      includeAssetUrl: false,
      preferRecent: true,
    });

    if (sampledRecent.length > 0) {
      const previewLines = sampledRecent
        .map(photo => {
          const name = photo.filePath.split('/').pop() || photo.filePath;
          return `${name} (${photo.modifiedAt})`;
        })
        .join('\n');
      return this.createSuccessResult(
        {
          photos: sampledRecent,
          success: true,
          operation: 'get_recent_photos',
        },
        `Sampled ${sampledRecent.length} recent photos with local file paths.\n\n${previewLines}`
      );
    }

    const script = `
      tell application "Photos"
        set allPhotos to media items
        set photosCount to count of allPhotos

        if photosCount is 0 then
          return "No photos found"
        end if

        set resultList to {}
        set maxPhotos to ${safeLimit}
        if photosCount < maxPhotos then set maxPhotos to photosCount

        -- Iterate from the end to get the most recent photos
        repeat with i from photosCount to (photosCount - maxPhotos + 1) by -1
          try
            set currentPhoto to item i of allPhotos
            set photoDate to date of currentPhoto
            set photoName to ""
            set photoFilename to ""

            try
              set photoName to name of currentPhoto
            end try

            try
              set photoFilename to filename of currentPhoto
            end try

            set displayName to photoName
            if displayName is missing value or displayName is "" then
              if photoFilename is not missing value and photoFilename is not "" then
                set displayName to photoFilename
              else
                set displayName to "Untitled"
              end if
            end if

            set photoInfo to displayName & " (" & (photoDate as string) & ")"

            try
              set photoKeywords to keywords of currentPhoto
              if photoKeywords is not {} then
                set photoInfo to photoInfo & " [Keywords: " & (photoKeywords as string) & "]"
              end if
            end try

            set end of resultList to photoInfo
          on error
            -- Skip photos that can't be processed
          end try
        end repeat

        return "Recent photos (" & photosCount & " total, showing " & (count of resultList) & "):" & return & (resultList as string)
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT,
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to get recent photos');
    }

    return this.formatSuccessResult(`**Recent Photos**\n\n${result.output}`);
  }

  private async listPhotos(options: {
    sort?: unknown;
    thumbnails?: unknown;
    limit: number;
    includeAssetUrl?: unknown;
    assetMode?: unknown;
    discoveryMaxDirectories?: unknown;
    discoveryMaxCandidates?: unknown;
    thumbnailMaxSize?: number;
    thumbnailQuality?: number;
  }): Promise<CallToolResult> {
    const normalizedSort =
      typeof options.sort === 'string' && options.sort.trim().length > 0
        ? options.sort.trim().toLowerCase()
        : 'recent';

    if (normalizedSort === 'recent') {
      return this.getRecentPhotos(options.limit);
    }

    if (normalizedSort === 'random') {
      return this.getRandomPhotos({
        limit: options.limit,
        thumbnails: options.thumbnails === true,
        includeAssetUrl: options.includeAssetUrl,
        assetMode: options.assetMode,
        discoveryMaxDirectories: options.discoveryMaxDirectories,
        discoveryMaxCandidates: options.discoveryMaxCandidates,
        thumbnailMaxSize: options.thumbnailMaxSize,
        thumbnailQuality: options.thumbnailQuality,
      });
    }

    return this.formatErrorResult('Invalid sort value. Use "recent" or "random".');
  }

  private async getRandomPhotos(options: {
    limit: number;
    thumbnails: boolean;
    includeAssetUrl?: unknown;
    assetMode?: unknown;
    discoveryMaxDirectories?: unknown;
    discoveryMaxCandidates?: unknown;
    thumbnailMaxSize?: number;
    thumbnailQuality?: number;
  }): Promise<CallToolResult> {
    const safeLimit = Math.max(1, Math.min(Number(options.limit) || 5, 20));
    const photos = await sampleRandomPhotos({
      count: safeLimit,
      includeAssetUrl:
        typeof options.includeAssetUrl === 'boolean' ? options.includeAssetUrl : undefined,
      assetMode:
        options.assetMode === 'thumbnail' ||
        options.assetMode === 'full' ||
        options.assetMode === 'raw'
          ? options.assetMode
          : undefined,
      discoveryMaxDirectories:
        typeof options.discoveryMaxDirectories === 'number' &&
        Number.isFinite(options.discoveryMaxDirectories)
          ? options.discoveryMaxDirectories
          : undefined,
      discoveryMaxCandidates:
        typeof options.discoveryMaxCandidates === 'number' &&
        Number.isFinite(options.discoveryMaxCandidates)
          ? options.discoveryMaxCandidates
          : undefined,
      thumbnails: options.thumbnails,
      thumbnailMaxSize:
        typeof options.thumbnailMaxSize === 'number' && Number.isFinite(options.thumbnailMaxSize)
          ? options.thumbnailMaxSize
          : undefined,
      thumbnailQuality:
        typeof options.thumbnailQuality === 'number' && Number.isFinite(options.thumbnailQuality)
          ? options.thumbnailQuality
          : undefined,
      preferRecent: true,
    });

    if (photos.length === 0) {
      return this.createSuccessResult(
        {
          photos: [],
          success: true,
          operation: options.thumbnails ? 'get_random_photos_thumbnails' : 'get_random_photos',
        },
        options.thumbnails
          ? 'No random photos found for thumbnail sampling.'
          : 'No random photos found.'
      );
    }

    const messagePrefix = options.thumbnails
      ? `Sampled ${photos.length} random photos with compressed thumbnails`
      : `Sampled ${photos.length} random photos`;
    return this.createSuccessResult(
      {
        photos,
        success: true,
        operation: options.thumbnails ? 'get_random_photos_thumbnails' : 'get_random_photos',
      },
      `${messagePrefix} (slight recency preference).`
    );
  }

  private async exportPhoto(photoName: string, exportPath: string): Promise<CallToolResult> {
    if (!photoName || !exportPath) {
      return this.formatErrorResult(
        'Photo name and export path are required for export_photo action'
      );
    }

    const script = `
      tell application "Photos"
        set allPhotos to media items
        set photoFound to false

        repeat with currentPhoto in allPhotos
          try
            if name of currentPhoto is "${this.escapeAppleScriptString(photoName)}" then
              set photoFound to true
              export {currentPhoto} to POSIX file "${this.escapeAppleScriptString(exportPath)}"
              return "Photo exported: ${this.escapeAppleScriptString(photoName)} → ${this.escapeAppleScriptString(exportPath)}"
            end if
          on error errorMessage
            return "Error exporting photo: " & errorMessage
          end try
        end repeat

        if not photoFound then
          return "Photo not found: ${this.escapeAppleScriptString(photoName)}"
        end if
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT * 3, // Export operations can take longer
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to export photo');
    }

    return this.formatSuccessResult(`📤 **Photo Exported**\n\n${result.output}`);
  }

  private async getPhotoInfo(photoName: string): Promise<CallToolResult> {
    if (!photoName) {
      return this.formatErrorResult('Photo name is required for get_photo_info action');
    }

    const localDerivativeInfo = this.resolveLocalDerivativePhotoInfo(photoName);
    if (localDerivativeInfo) {
      const infoText = [
        '📸 Photo Information',
        `Name: ${localDerivativeInfo.name}`,
        `Date: ${new Date(localDerivativeInfo.modifiedAt).toString()}`,
        `Local Path: ${localDerivativeInfo.filePath}`,
        `Size: ${localDerivativeInfo.sizeBytes} bytes`,
      ].join('\n');
      return this.formatSuccessResult(`📸 **Photo Information**\n\n${infoText}`, {
        source: 'photos_local_derivative_lookup',
        ...localDerivativeInfo,
      });
    }

    const script = `
      tell application "Photos"
        set targetPhoto to "${this.escapeAppleScriptString(photoName)}"
        set allPhotos to media items
        set photoFound to false

        repeat with currentPhoto in allPhotos
          try
            set photoNameValue to ""
            try
              set photoNameValue to name of currentPhoto
            end try

            set photoFilenameValue to ""
            try
              set photoFilenameValue to filename of currentPhoto
            end try

            if photoNameValue is targetPhoto or photoFilenameValue is targetPhoto then
              set photoFound to true
              set photoInfo to "📸 Photo Information\\n"
              set displayName to photoNameValue
              if displayName is missing value or displayName is "" then
                set displayName to photoFilenameValue
              end if
              set photoInfo to photoInfo & "Name: " & displayName & "\\n"
              set photoInfo to photoInfo & "Date: " & (date of currentPhoto as string) & "\\n"

              try
                set photoDescription to description of currentPhoto
                if photoDescription is not missing value and photoDescription is not "" then
                  set photoInfo to photoInfo & "Description: " & photoDescription & "\\n"
                end if
              end try

              try
                set photoKeywords to keywords of currentPhoto
                if photoKeywords is not {} then
                  set photoInfo to photoInfo & "Keywords: " & (photoKeywords as string) & "\\n"
                end if
              end try

              try
                set photoLocation to location of currentPhoto
                if photoLocation is not missing value then
                  set photoInfo to photoInfo & "Location: Available\\n"
                end if
              end try

              return photoInfo
            end if
          on error
            -- Skip photos that can't be processed
          end try
        end repeat

        if not photoFound then
          return "Photo not found: ${this.escapeAppleScriptString(photoName)}"
        end if
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT * 2,
    };

    const result = await this.executeAppleScriptWithTimeoutRetry(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to get photo info');
    }

    return this.formatSuccessResult(`📸 **Photo Information**\n\n${result.output}`);
  }

  private resolveLocalDerivativePhotoInfo(photoName: string): {
    name: string;
    filePath: string;
    modifiedAt: string;
    sizeBytes: number;
  } | null {
    const trimmed = String(photoName || '').trim();
    if (!trimmed) {
      return null;
    }

    const filename = path.basename(trimmed);
    if (!filename) {
      return null;
    }

    const candidates = new Set<string>();
    if (path.isAbsolute(trimmed)) {
      candidates.add(trimmed);
    }

    const firstChar = filename.charAt(0);
    if (firstChar) {
      const derivativesRoot = path.join(
        os.homedir(),
        'Pictures',
        'Photos Library.photoslibrary',
        'resources',
        'derivatives',
        'masters'
      );
      for (const dirName of [firstChar, firstChar.toUpperCase(), firstChar.toLowerCase()]) {
        candidates.add(path.join(derivativesRoot, dirName, filename));
      }
    }

    for (const candidate of candidates) {
      try {
        if (!fs.existsSync(candidate)) {
          continue;
        }
        const stat = fs.statSync(candidate);
        if (!stat.isFile()) {
          continue;
        }
        return {
          name: filename,
          filePath: candidate,
          modifiedAt: new Date(stat.mtimeMs).toISOString(),
          sizeBytes: stat.size,
        };
      } catch {
        // Ignore candidate resolution errors.
      }
    }

    return null;
  }

  private async executeAppleScriptWithTimeoutRetry(
    context: AppleScriptContext
  ): Promise<AppleScriptResult> {
    const firstAttempt = await this.executeAppleScript(context);
    if (firstAttempt.success) {
      return firstAttempt;
    }

    const errorText = String(firstAttempt.error || '').toLowerCase();
    if (!errorText.includes('timed out')) {
      return firstAttempt;
    }

    const baseTimeout =
      typeof context.timeout === 'number' && Number.isFinite(context.timeout) && context.timeout > 0
        ? context.timeout
        : EXECUTION_TIMEOUTS.GENERIC_SCRIPT;

    const retryTimeout = Math.min(baseTimeout * 2, EXECUTION_TIMEOUTS.GENERIC_SCRIPT * 8);
    return this.executeAppleScript({ ...context, timeout: retryTimeout });
  }

  private getDateRangeScript(dateRange: string): string {
    switch (dateRange) {
      case 'today':
        return `
        set startDate to current date
        set time of startDate to 0
        set endDate to startDate + (1 * days) - 1
        `;
      case 'this_week':
        return `
        set startDate to current date
        set time of startDate to 0
        set startDate to startDate - ((weekday of startDate) - 1) * days
        set endDate to startDate + (7 * days) - 1
        `;
      case 'this_month':
        return `
        set startDate to current date
        set time of startDate to 0
        set day of startDate to 1
        set endDate to startDate + (31 * days) - 1
        `;
      case 'this_year':
        return `
        set startDate to current date
        set time of startDate to 0
        set day of startDate to 1
        set month of startDate to January
        set endDate to current date
        `;
      case 'all':
        return `
        -- No date filtering
        `;
      default:
        // Assume custom date range format "YYYY-MM-DD to YYYY-MM-DD"
        if (dateRange.includes(' to ')) {
          const [start, end] = dateRange.split(' to ');
          return `
          set startDate to date "${this.escapeAppleScriptString(start)}"
          set endDate to date "${this.escapeAppleScriptString(end)} 23:59:59"
          `;
        }
        // Default to this month
        return `
        set startDate to current date
        set time of startDate to 0
        set day of startDate to 1
        set endDate to startDate + (31 * days) - 1
        `;
    }
  }
}
