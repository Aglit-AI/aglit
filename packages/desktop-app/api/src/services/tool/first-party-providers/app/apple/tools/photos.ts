import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../base-apple-tool';
import { AppleScriptContext } from '../types';
import { EXECUTION_TIMEOUTS } from '../constants';

/**
 * Tool for managing photos via macOS Photos app
 */
export class PhotosTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_photos';
  }

  get name(): string {
    return 'p1_app_photos';
  }

  get displayName(): string {
    return 'Manage Photos';
  }

  get description(): string {
    return 'Browse, search, and manage photos using the macOS Photos app. Can search by keywords, dates, and organize in albums.';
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

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        action: {
          type: 'string',
          enum: [
            'search_photos',
            'list_albums',
            'create_album',
            'add_to_album',
            'get_recent_photos',
            'export_photo',
            'get_photo_info',
          ],
          description:
            'Action to perform: search photos, list albums, create album, add photos to album, get recent photos, export photo, or get photo info',
        },
        query: {
          type: 'string',
          description:
            'Search query for photo keywords, titles, or descriptions (required for search_photos)',
        },
        album_name: {
          type: 'string',
          description: 'Name of album (required for create_album, add_to_album actions)',
        },
        photo_name: {
          type: 'string',
          description:
            'Name/title of specific photo (required for add_to_album, export_photo, get_photo_info actions)',
        },
        date_range: {
          type: 'string',
          description:
            'Date range for filtering photos: "today", "this_week", "this_month", "this_year", or "YYYY-MM-DD to YYYY-MM-DD" (optional)',
          default: 'this_month',
        },
        export_path: {
          type: 'string',
          description: 'File path to export photo to (required for export_photo action)',
        },
        limit: {
          type: 'number',
          description: 'Maximum number of results to return (default: 20)',
          default: 20,
          minimum: 1,
          maximum: 100,
        },
      },
      required: ['action'],
    };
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
        limit = 20,
      } = args;

      if (!action) {
        return this.formatErrorResult('Action is required');
      }

      switch (action) {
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

    const dateFilter = this.getDateRangeScript(dateRange);

    const script = `
      tell application "Photos"
        ${dateFilter}

        set allPhotos to media items
        set searchResults to {}
        set resultCount to 0

        repeat with currentPhoto in allPhotos
          if resultCount >= ${limit} then exit repeat

          try
            set photoName to name of currentPhoto
            set photoKeywords to keywords of currentPhoto
            set photoDescription to description of currentPhoto
            set photoDate to date of currentPhoto

            -- Apply date filter if specified
            if ${dateRange !== 'all'} then
              if photoDate < startDate or photoDate > endDate then
                -- Skip this photo as it's outside date range
              else
                -- Photo is within date range, proceed with search
                if (photoName contains "${query}") or (photoDescription contains "${query}") then
                  set resultCount to resultCount + 1
                  set photoInfo to "📸 " & photoName & " (" & (photoDate as string) & ")"

                  if photoKeywords is not {} then
                    set photoInfo to photoInfo & " [Keywords: " & (photoKeywords as string) & "]"
                  end if

                  set end of searchResults to photoInfo
                end if
              end if
            else
              -- No date filter, just search
              if (photoName contains "${query}") or (photoDescription contains "${query}") then
                set resultCount to resultCount + 1
                set photoInfo to "📸 " & photoName & " (" & (photoDate as string) & ")"

                if photoKeywords is not {} then
                  set photoInfo to photoInfo & " [Keywords: " & (photoKeywords as string) & "]"
                end if

                set end of searchResults to photoInfo
              end if
            end if

          on error
            -- Skip photos that can't be processed
          end try
        end repeat

        if searchResults is {} then
          return "No photos found matching: ${query}"
        else
          return "Found " & (count of searchResults) & " photos matching '${query}':\\n" & (searchResults as string)
        end if
      end tell
    `;

    const context: AppleScriptContext = {
      script: script.replace(/\${query}/g, this.escapeAppleScriptString(query)),
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT * 2, // Photos operations can take longer
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to search photos');
    }

    return this.formatSuccessResult(`🔍 **Photo Search Results**\n\n${result.output}`);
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
    const script = `
      tell application "Photos"
        set recentPhotos to media items
        set photosCount to count of recentPhotos

        if photosCount is 0 then
          return "No photos found"
        end if

        set resultList to {}
        set maxPhotos to ${limit}
        if photosCount < maxPhotos then set maxPhotos to photosCount

        -- Get the most recent photos (Photos are typically sorted by date)
        repeat with i from 1 to maxPhotos
          try
            set currentPhoto to item i of recentPhotos
            set photoName to name of currentPhoto
            set photoDate to date of currentPhoto

            set photoInfo to "📸 " & photoName & " (" & (photoDate as string) & ")"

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

        return "📸 Recent photos (" & photosCount & " total, showing " & (count of resultList) & "):\\n" & (resultList as string)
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

    return this.formatSuccessResult(`📸 **Recent Photos**\n\n${result.output}`);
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

    const script = `
      tell application "Photos"
        set allPhotos to media items
        set photoFound to false

        repeat with currentPhoto in allPhotos
          try
            if name of currentPhoto is "${this.escapeAppleScriptString(photoName)}" then
              set photoFound to true
              set photoInfo to "📸 Photo Information\\n"
              set photoInfo to photoInfo & "Name: " & (name of currentPhoto) & "\\n"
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
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT,
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to get photo info');
    }

    return this.formatSuccessResult(`📸 **Photo Information**\n\n${result.output}`);
  }

  private getDateRangeScript(dateRange: string): string {
    switch (dateRange) {
      case 'today':
        return `
        set startDate to (current date) - (time to GMT) - ((time of (current date)) - time to GMT)
        set endDate to startDate + (1 * days) - 1
        `;
      case 'this_week':
        return `
        set startDate to (current date) - ((weekday of (current date)) - 1) * days - (time to GMT) - ((time of (current date)) - time to GMT)
        set endDate to startDate + (7 * days) - 1
        `;
      case 'this_month':
        return `
        set startDate to (current date) - ((day of (current date)) - 1) * days - (time to GMT) - ((time of (current date)) - time to GMT)
        set endDate to startDate + (31 * days) - 1
        `;
      case 'this_year':
        return `
        set startDate to date ("1/1/" & (year of (current date)))
        set endDate to date ("12/31/" & (year of (current date)) & " 23:59:59")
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
        set startDate to (current date) - ((day of (current date)) - 1) * days - (time to GMT) - ((time of (current date)) - time to GMT)
        set endDate to startDate + (31 * days) - 1
        `;
    }
  }
}
