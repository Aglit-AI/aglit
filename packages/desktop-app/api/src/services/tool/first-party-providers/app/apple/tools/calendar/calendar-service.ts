import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import plist from 'plist';

export interface CalendarDirectory {
  name: string;
  store?: string;
  directoryPath: string;
  eventsPath: string;
}

export interface CalendarLookupResult {
  matched: CalendarDirectory[];
  missing: string[];
}

const CALENDAR_ROOTS = [
  path.join(
    os.homedir(),
    'Library',
    'Group Containers',
    'group.com.apple.calendar',
    'Library',
    'Calendars'
  ),
  path.join(os.homedir(), 'Library', 'Calendars'),
];

export async function discoverCalendarDirectories(): Promise<CalendarDirectory[]> {
  const results: CalendarDirectory[] = [];
  const seen = new Set<string>();

  for (const root of CALENDAR_ROOTS) {
    try {
      const entries = await fs.readdir(root, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || !entry.name.endsWith('.calendar')) continue;

        const directoryPath = path.join(root, entry.name);
        if (seen.has(directoryPath)) continue;

        const infoPath = path.join(directoryPath, 'Info.plist');
        const eventsPath = path.join(directoryPath, 'Events');

        let name = entry.name.replace(/\.calendar$/i, '') || 'Untitled Calendar';
        let store: string | undefined;

        try {
          const plistBuffer = await fs.readFile(infoPath);
          const info = plist.parse(plistBuffer.toString()) as Record<string, any>;
          if (typeof info?.Title === 'string' && info.Title.trim()) {
            name = info.Title.trim();
          }
          if (typeof info?.SourceTitle === 'string' && info.SourceTitle.trim()) {
            store = info.SourceTitle.trim();
          } else if (
            typeof info?.CalDAVAccountDescription === 'string' &&
            info.CalDAVAccountDescription.trim()
          ) {
            store = info.CalDAVAccountDescription.trim();
          }
        } catch {
          // Ignore plist parsing issues and fall back to folder-derived values
        }

        results.push({ name, store, directoryPath, eventsPath });
        seen.add(directoryPath);
      }
    } catch {
      // Ignore roots that are unavailable in the current environment
    }
  }

  return results;
}

export function resolveCalendars(
  calendars: CalendarDirectory[],
  requestedNames?: string[]
): CalendarLookupResult {
  if (!requestedNames || requestedNames.length === 0) {
    return { matched: calendars, missing: [] };
  }

  const matched: CalendarDirectory[] = [];
  const missing: string[] = [];
  const normalized = calendars.map(calendar => ({
    calendar,
    name: calendar.name.trim().toLowerCase(),
    store: calendar.store?.trim().toLowerCase(),
  }));

  for (const rawName of requestedNames) {
    const { name: targetName, store: targetStore } = parseRequestedCalendar(rawName);
    const candidates = normalized.filter(item => {
      if (item.name !== targetName) return false;
      if (!targetStore) return true;
      return item.store === targetStore;
    });

    if (candidates.length === 0) {
      missing.push(rawName);
      continue;
    }

    candidates.forEach(candidate => matched.push(candidate.calendar));
  }

  const uniqueMatched: CalendarDirectory[] = [];
  const seenPaths = new Set<string>();
  for (const calendar of matched) {
    if (seenPaths.has(calendar.directoryPath)) continue;
    uniqueMatched.push(calendar);
    seenPaths.add(calendar.directoryPath);
  }

  return { matched: uniqueMatched, missing };
}

function parseRequestedCalendar(raw: string): { name: string; store?: string } {
  const cleaned = raw.trim();
  if (!cleaned) {
    return { name: '', store: undefined };
  }

  const parts = cleaned.split(' — ');
  const name = parts[0]?.trim().toLowerCase() ?? '';
  const store = parts[1]?.trim().toLowerCase() || undefined;

  return { name, store };
}

export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

export interface IcsComponents {
  calendarProperties: string[];
  timezones: string[];
  events: string[];
}

export function extractIcsComponents(content: string): IcsComponents {
  const normalized = content.replace(/\r\n/g, '\n');
  const unfolded = unfoldLines(normalized);
  const lines = unfolded
    .split('\n')
    .map(line => line.trimEnd())
    .filter(line => line.length > 0);

  const calendarProps = new Set<string>();
  const timezones = new Set<string>();
  const events: string[] = [];

  interface BlockState {
    name: string;
    lines: string[];
  }

  const stack: BlockState[] = [];

  for (const line of lines) {
    if (line === 'BEGIN:VCALENDAR' || line === 'END:VCALENDAR') {
      continue;
    }

    if (line.startsWith('BEGIN:')) {
      const blockName = line.slice('BEGIN:'.length).toUpperCase();
      stack.push({ name: blockName, lines: [line] });
      continue;
    }

    if (line.startsWith('END:')) {
      const block = stack.pop();
      if (block) {
        block.lines.push(line);
        const blockText = block.lines.join('\r\n');
        if (stack.length > 0) {
          stack[stack.length - 1].lines.push(blockText);
        } else if (block.name === 'VTIMEZONE') {
          timezones.add(blockText);
        } else if (block.name === 'VEVENT') {
          events.push(blockText);
        } else {
          calendarProps.add(blockText);
        }
      }
      continue;
    }

    if (stack.length > 0) {
      stack[stack.length - 1].lines.push(line);
    } else {
      const upperLine = line.toUpperCase();
      if (
        upperLine.startsWith('CALSCALE') ||
        upperLine.startsWith('METHOD') ||
        upperLine.startsWith('X-WR-TIMEZONE') ||
        upperLine.startsWith('X-APPLE-CALENDAR-COLOR')
      ) {
        calendarProps.add(line);
      }
    }
  }

  return {
    calendarProperties: Array.from(calendarProps),
    timezones: Array.from(timezones),
    events,
  };
}

export interface ParsedCalendarEvent {
  title: string;
  location: string;
  url: string;
  notes: string;
  allDay: boolean;
  start: Date;
  end: Date;
  timezone?: string;
}

export function parseEventFromIcs(content: string): ParsedCalendarEvent | null {
  const match = content.match(/BEGIN:VEVENT[\s\S]*END:VEVENT/i);
  if (!match) return null;

  const unfolded = unfoldLines(match[0].replace(/\r\n/g, '\n'));
  const rawLines = unfolded
    .split('\n')
    .map(line => line.trimEnd())
    .filter(
      line =>
        line.length > 0 &&
        line.toUpperCase() !== 'BEGIN:VEVENT' &&
        line.toUpperCase() !== 'END:VEVENT'
    );

  const data = new Map<string, { value: string; params: Record<string, string> }>();

  for (const line of rawLines) {
    const separatorIndex = line.indexOf(':');
    if (separatorIndex === -1) continue;

    const keyPart = line.slice(0, separatorIndex);
    const valuePart = line.slice(separatorIndex + 1);
    const [property, ...paramParts] = keyPart.split(';');
    const params: Record<string, string> = {};
    for (const param of paramParts) {
      const [name, val] = param.split('=');
      if (!name || val === undefined) continue;
      params[name.trim().toUpperCase()] = val.trim();
    }
    data.set(property.trim().toUpperCase(), { value: valuePart.trim(), params });
  }

  const summary = unescapeIcsText(data.get('SUMMARY')?.value ?? '');
  const location = unescapeIcsText(data.get('LOCATION')?.value ?? '');
  const url = unescapeIcsText(data.get('URL')?.value ?? '');
  const notes = unescapeIcsText(data.get('DESCRIPTION')?.value ?? '');

  const { date: startDate, allDay } = parseDateValue(data.get('DTSTART'));
  if (!startDate) return null;

  const { date: endDate } = parseDateValue(data.get('DTEND'), allDay, startDate);
  const timezone = data.get('DTSTART')?.params['TZID'];

  return {
    title: summary,
    location,
    url,
    notes,
    allDay,
    start: startDate,
    end: endDate ?? startDate,
    timezone,
  };
}

function unfoldLines(input: string): string {
  const lines = input.split('\n');
  const unfolded: string[] = [];

  for (const line of lines) {
    if (!unfolded.length) {
      unfolded.push(line);
      continue;
    }

    if (line.startsWith(' ') || line.startsWith('\t')) {
      unfolded[unfolded.length - 1] += line.slice(1);
    } else {
      unfolded.push(line);
    }
  }

  return unfolded.join('\n');
}

function unescapeIcsText(value: string): string {
  return value
    .replace(/\\n/g, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

function parseDateValue(
  entry: { value: string; params: Record<string, string> } | undefined,
  fallbackAllDay = false,
  fallbackDate?: Date
): { date: Date | undefined; allDay: boolean } {
  if (!entry) {
    return { date: fallbackDate, allDay: fallbackAllDay };
  }

  const raw = entry.value;
  const params = entry.params;
  const valueType = params['VALUE']?.toUpperCase();
  const tzid = params['TZID'];

  if (valueType === 'DATE' || /^\d{8}$/.test(raw)) {
    const match = raw.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (!match) return { date: fallbackDate, allDay: true };
    const [, year, month, day] = match;
    return {
      date: new Date(Number(year), Number(month) - 1, Number(day)),
      allDay: true,
    };
  }

  const dateMatch = raw.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (!dateMatch) {
    return { date: fallbackDate, allDay: fallbackAllDay };
  }

  const [, y, m, d, hh, mm, ss, zFlag] = dateMatch;
  const year = Number(y);
  const month = Number(m) - 1;
  const day = Number(d);
  const hour = Number(hh);
  const minute = Number(mm);
  const second = Number(ss);

  if (zFlag === 'Z') {
    return {
      date: new Date(Date.UTC(year, month, day, hour, minute, second)),
      allDay: false,
    };
  }

  if (tzid) {
    const utcMillis = getUtcMillisFromTimeZone(year, month, day, hour, minute, second, tzid);
    return {
      date: new Date(utcMillis),
      allDay: false,
    };
  }

  return {
    date: new Date(year, month, day, hour, minute, second),
    allDay: false,
  };
}

function getUtcMillisFromTimeZone(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string
): number {
  const localDate = new Date(Date.UTC(year, month, day, hour, minute, second));
  const tzDate = new Date(localDate);
  const offset = getTimeZoneOffsetMinutes(tzDate, timeZone);
  return localDate.getTime() - offset * 60_000;
}

function getTimeZoneOffsetMinutes(date: Date, timeZone: string): number {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  const parts = formatter.formatToParts(date);
  const data: Record<string, number> = {};
  for (const part of parts) {
    if (part.type === 'literal') continue;
    data[part.type] = Number(part.value);
  }

  const formatted = Date.UTC(
    data.year,
    (data.month ?? 1) - 1,
    data.day ?? 1,
    data.hour ?? 0,
    data.minute ?? 0,
    data.second ?? 0
  );

  return (formatted - date.getTime()) / 60_000;
}
