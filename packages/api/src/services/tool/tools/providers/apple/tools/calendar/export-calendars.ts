import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { ToolExecutionContext } from '../../../../../tool-provider-types';
import { FileStorageManager } from '../../../../../../core/file-storage-manager';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

/**
 * Export all calendars to .ics files for fast searching
 */
export class ExportCalendarsTool extends BaseAppleTool {
  private storageManager: FileStorageManager;

  constructor() {
    super();
    this.storageManager = new FileStorageManager();
  }

  get id(): string {
    return '1p_apple_export_calendars';
  }

  get name(): string {
    return '1p_apple_export_calendars';
  }

  get description(): string {
    return 'Export all calendars to .ics files in the session directory for fast searching with Glob and Read tools';
  }

  get shortDescription(): string {
    return 'Export calendars to .ics files';
  }

  get categories(): string[] {
    return ['Apple'];
  }

  get providerId(): string {
    return 'apple';
  }

  get requiredApp(): string | undefined {
    return "Calendar";
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        calendar_names: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional array of calendar names to export (exports all if not specified)'
        }
      },
      required: []
    };
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { calendar_names } = args;

      // Determine export directory - session directory or fallback to /tmp
      let exportDir: string;
      if (context?.sessionId && context?.agentId) {
        const sessionPath = this.storageManager.getFullFilePath(
          ['agents', context.agentId, 'sessions', context.sessionId, 'calendar'],
          { ensureDirectory: true }
        );
        exportDir = sessionPath;
      } else {
        exportDir = path.join(os.tmpdir(), 'calendar-exports');
        if (!fs.existsSync(exportDir)) {
          fs.mkdirSync(exportDir, { recursive: true });
        }
      }

      // Get list of calendars to export
      let calendarListScript = '';
      if (calendar_names && calendar_names.length > 0) {
        const calendarSelectors = calendar_names.map((name: string) =>
          `calendar "${this.escapeAppleScriptString(name)}"`
        ).join(', ');
        calendarListScript = `set calendarsToExport to {${calendarSelectors}}`;
      } else {
        calendarListScript = `set calendarsToExport to every calendar`;
      }

      // Export each calendar to .ics file
      const script = `
        tell application "Calendar"
          ${calendarListScript}

          set exportResults to {}

          repeat with targetCal in calendarsToExport
            set calName to name of targetCal
            set eventsList to events of targetCal

            -- Build .ics content
            set icsContent to "BEGIN:VCALENDAR" & linefeed
            set icsContent to icsContent & "VERSION:2.0" & linefeed
            set icsContent to icsContent & "PRODID:-//Apple Inc.//Mac OS X//EN" & linefeed
            set icsContent to icsContent & "X-WR-CALNAME:" & calName & linefeed

            repeat with evt in eventsList
              set icsContent to icsContent & "BEGIN:VEVENT" & linefeed
              set icsContent to icsContent & "SUMMARY:" & (summary of evt) & linefeed
              set icsContent to icsContent & "DTSTART:" & my formatICSDate(start date of evt) & linefeed
              set icsContent to icsContent & "DTEND:" & my formatICSDate(end date of evt) & linefeed

              if location of evt is not missing value then
                set icsContent to icsContent & "LOCATION:" & (location of evt) & linefeed
              end if

              if description of evt is not missing value then
                set icsContent to icsContent & "DESCRIPTION:" & (description of evt) & linefeed
              end if

              set icsContent to icsContent & "END:VEVENT" & linefeed
            end repeat

            set icsContent to icsContent & "END:VCALENDAR"

            set end of exportResults to {calName:calName, content:icsContent}
          end repeat

          return exportResults
        end tell

        on formatICSDate(theDate)
          set y to year of theDate as string
          set m to text -2 thru -1 of ("0" & (month of theDate as integer))
          set d to text -2 thru -1 of ("0" & (day of theDate as integer))
          set h to text -2 thru -1 of ("0" & (hours of theDate as integer))
          set min to text -2 thru -1 of ("0" & (minutes of theDate as integer))
          set s to text -2 thru -1 of ("0" & (seconds of theDate as integer))
          return y & m & d & "T" & h & min & s
        end formatICSDate
      `;

      const scriptContext: AppleScriptContext = {
        script,
        returnType: 'string',
        timeout: 0, // No timeout
        appName: 'Calendar'
      };

      const result = await this.executeAppleScript(scriptContext);

      if (!result.success) {
        return this.formatErrorResult(result.error || 'Failed to export calendars');
      }

      // Parse the AppleScript result and write .ics files
      // Note: AppleScript returns a record for each calendar
      // For now, we'll use a simpler approach - get calendar names first

      // Get calendar names
      const listScript = `
        tell application "Calendar"
          ${calendarListScript}
          set nameList to {}
          repeat with cal in calendarsToExport
            set end of nameList to name of cal
          end repeat
          set AppleScript's text item delimiters to "|||"
          set result to nameList as text
          set AppleScript's text item delimiters to ""
          return result
        end tell
      `;

      const listContext: AppleScriptContext = {
        script: listScript,
        returnType: 'string',
        timeout: 0,
        appName: 'Calendar'
      };

      const listResult = await this.executeAppleScript(listContext);
      if (!listResult.success) {
        return this.formatErrorResult('Failed to get calendar list');
      }

      const calendarNamesToExport = (listResult.output || '').trim().split('|||');
      const exportedFiles: string[] = [];

      // Export each calendar individually
      for (const calName of calendarNamesToExport) {
        const exportScript = this.buildExportScript(calName);
        const exportContext: AppleScriptContext = {
          script: exportScript,
          returnType: 'string',
          timeout: 0,
          appName: 'Calendar'
        };

        const exportResult = await this.executeAppleScript(exportContext);
        if (exportResult.success && exportResult.output) {
          // Write to file
          const sanitizedName = calName.replace(/[^a-zA-Z0-9-_]/g, '_');
          const exportPath = path.join(exportDir, `${sanitizedName}.ics`);
          fs.writeFileSync(exportPath, exportResult.output, 'utf-8');
          exportedFiles.push(exportPath);
        }
      }

      const globPattern = `${exportDir}/*.ics`;

      return this.formatSuccessResult(`📅 **Calendars Exported Successfully**

Exported ${exportedFiles.length} calendars to .ics files.

**To search events:**
1. Use Glob("${globPattern}") to list all calendar files
2. Use Read tool to open specific calendar files
3. Search file content for events by SUMMARY, LOCATION, or DESCRIPTION

**Export Directory:** ${exportDir}
**Files:** ${exportedFiles.map(f => path.basename(f)).join(', ')}`);
    } catch (error: any) {
      console.error(`❌ [ExportCalendarsTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to export calendars');
    }
  }

  private buildExportScript(calendarName: string): string {
    return `
      tell application "Calendar"
        set targetCal to calendar "${this.escapeAppleScriptString(calendarName)}"
        set eventsList to events of targetCal

        -- Build .ics content
        set icsContent to "BEGIN:VCALENDAR" & linefeed
        set icsContent to icsContent & "VERSION:2.0" & linefeed
        set icsContent to icsContent & "PRODID:-//Apple Inc.//Mac OS X//EN" & linefeed
        set icsContent to icsContent & "X-WR-CALNAME:${this.escapeAppleScriptString(calendarName)}" & linefeed

        repeat with evt in eventsList
          set icsContent to icsContent & "BEGIN:VEVENT" & linefeed
          set icsContent to icsContent & "SUMMARY:" & (summary of evt) & linefeed
          set icsContent to icsContent & "DTSTART:" & my formatICSDate(start date of evt) & linefeed
          set icsContent to icsContent & "DTEND:" & my formatICSDate(end date of evt) & linefeed

          if location of evt is not missing value then
            set icsContent to icsContent & "LOCATION:" & (location of evt) & linefeed
          end if

          if description of evt is not missing value then
            set descText to description of evt
            -- Escape newlines in description
            set AppleScript's text item delimiters to linefeed
            set descParts to text items of descText
            set AppleScript's text item delimiters to "\\n"
            set escapedDesc to descParts as text
            set AppleScript's text item delimiters to ""
            set icsContent to icsContent & "DESCRIPTION:" & escapedDesc & linefeed
          end if

          set icsContent to icsContent & "END:VEVENT" & linefeed
        end repeat

        set icsContent to icsContent & "END:VCALENDAR"

        return icsContent
      end tell

      on formatICSDate(theDate)
        set y to year of theDate as string
        set m to text -2 thru -1 of ("0" & (month of theDate as integer))
        set d to text -2 thru -1 of ("0" & (day of theDate as integer))
        set h to text -2 thru -1 of ("0" & (hours of theDate as integer))
        set min to text -2 thru -1 of ("0" & (minutes of theDate as integer))
        set s to text -2 thru -1 of ("0" & (seconds of theDate as integer))
        return y & m & d & "T" & h & min & s
      end formatICSDate
    `;
  }
}
