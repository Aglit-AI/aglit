import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const WEATHER_TODAY_URL = 'https://weather.com/weather/today';

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const toFiniteNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

const toTabId = (value: unknown): string | number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  return /^\d+$/.test(text) ? Number(text) : text;
};

const toTargetArgs = (target: { tabId?: string | number }): Record<string, unknown> => ({
  ...(target.tabId !== undefined ? { tabId: target.tabId } : {}),
});

const parsePayload = (result: any): any =>
  result?.returnValue ?? result?.structuredResponse?.result ?? result?.result ?? result;

const normalizeLower = (value: unknown): string => {
  const text = toNonEmptyString(value);
  return text ? text.toLowerCase() : '';
};

const looksLikeNotFound = (url: unknown, title: unknown): boolean => {
  const normalizedUrl = normalizeLower(url);
  const normalizedTitle = normalizeLower(title);
  return (
    normalizedTitle.includes('404') ||
    normalizedTitle.includes('not found') ||
    normalizedUrl.includes('/not-found') ||
    normalizedUrl.includes('/search/enhancedlocalsearch')
  );
};

const browserCall = async (
  action: string,
  args: Record<string, unknown>,
  reason: string,
  timeoutMs = 30_000
): Promise<any> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action, ...args },
    reason,
    timeoutMs,
    hiddenFromConversation: true,
  });
  return unwrapToolResult(response) || {};
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action;
  const query = toNonEmptyString(context.input.query);
  const targetUrl = WEATHER_TODAY_URL;

  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined ? 1_000 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));

  const target = {
    tabId: toTabId(context.input.tabId),
  };
  const navResult = await browserCall(
    'navigate',
    {
      ...toTargetArgs(target),
      ...(toNonEmptyString(context.input.browserType)
        ? { browserType: toNonEmptyString(context.input.browserType) }
        : {}),
      ...(toFiniteNumber(context.input.displayNumber) !== undefined
        ? { displayNumber: toFiniteNumber(context.input.displayNumber) }
        : {}),
      ...(target.tabId === undefined ? { openInNewTab: true } : {}),
      openInBackground: true,
      background: true,
      active: false,
      url: targetUrl,
    },
    `${context.toolId}:${action}: navigate`
  );

  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const resolvedTarget = {
    tabId: toTabId(navResult?.tabId) ?? target.tabId,
    appId: toNonEmptyString(navResult?.appId) || 'weather',
  };

  const extractionResult = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(resolvedTarget),
      code: `(() => {
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
        const pageUrl = String(location.href || '');
        const pageTitle = normalize(document.title || '');
        const bodyText = normalize(document.body?.innerText || '');

        const extractLocation = () => {
          const headingCandidate = normalize(
            document.querySelector('[data-testid*="CurrentConditions" i] [data-testid*="Location" i]')?.textContent ||
              document.querySelector('[data-testid*="Location" i]')?.textContent ||
              ''
          );
          if (headingCandidate && !/^\\d+\\s*°/.test(headingCandidate)) {
            return headingCandidate;
          }

          const weatherNowMatch =
            bodyText.match(/(?:^|\\s)([A-Z][A-Za-z.'\\- ]+,\\s*[A-Z][A-Za-z.'\\- ]+,\\s*[A-Z][A-Za-z.'\\- ]+)\\s+Weather\\s+Now/i) ||
            bodyText.match(/(?:^|\\s)([A-Z][A-Za-z.'\\- ]+,\\s*[A-Z][A-Za-z.'\\- ]+)\\s+Weather\\s+Now/i);
          if (weatherNowMatch?.[1]) {
            return normalize(weatherNowMatch[1]);
          }

          const pathLocationMatch = pageUrl.match(/\\/weather\\/today\\/l\\/([^/?#]+)/i);
          if (pathLocationMatch?.[1]) {
            return decodeURIComponent(pathLocationMatch[1]);
          }

          return '';
        };

        const extractHourlyForecast = () => {
          const start = bodyText.indexOf('Hourly Weather');
          const end = bodyText.indexOf('Next 48 Hours');
          const scoped =
            start >= 0
              ? bodyText.slice(start, end > start ? end : start + 9000)
              : bodyText;

          const sanitized = scoped
            .replace(/Rain Drop/gi, ' ')
            .replace(/Arrow\\s+(?:Down|Up)/gi, ' ')
            .replace(/PlusMinus/gi, ' ')
            .replace(/\\s+/g, ' ')
            .trim();

          const rows = [];
          const seenTimes = new Set();
          const detailedPattern =
            /(\\d{1,2}\\s?(?:am|pm|AM|PM))\\s+(-?\\d{1,3})°\\s+([A-Za-z][A-Za-z\\s\\/-]{2,36}?)\\s+(\\d{1,3})%\\s+(\\d{1,3})%\\s+(\\d{1,3})\\s?mph(?:\\s+([0-9.]+)\\s?in)?/g;
          let match;
          while ((match = detailedPattern.exec(sanitized)) !== null) {
            const time = normalize(match[1]).toUpperCase();
            if (!time || seenTimes.has(time)) {
              continue;
            }
            seenTimes.add(time);
            rows.push({
              time,
              temperatureF: Number(match[2]),
              condition: normalize(match[3]),
              precipitationChancePercent: Number(match[4]),
              humidityPercent: Number(match[5]),
              windMph: Number(match[6]),
              ...(match[7] ? { precipitationAmountIn: Number(match[7]) } : {}),
            });
            if (rows.length >= 24) {
              break;
            }
          }

          if (rows.length > 0) {
            return rows;
          }

          const fallbackPattern =
            /(\\d{1,2}\\s?(?:am|pm|AM|PM))\\s+(-?\\d{1,3})°\\s+([A-Za-z][A-Za-z\\s\\/-]{2,36}?)(?=\\s+\\d{1,3}%|\\s+\\d{1,3}\\s?mph|\\s+\\d{1,2}\\s?(?:am|pm|AM|PM)|$)/g;
          while ((match = fallbackPattern.exec(sanitized)) !== null) {
            const time = normalize(match[1]).toUpperCase();
            if (!time || seenTimes.has(time)) {
              continue;
            }
            seenTimes.add(time);
            rows.push({
              time,
              temperatureF: Number(match[2]),
              condition: normalize(match[3]),
            });
            if (rows.length >= 24) {
              break;
            }
          }

          return rows;
        };

        const locationName = extractLocation();
        const hourlyForecast = extractHourlyForecast();
        return {
          url: pageUrl,
          title: pageTitle,
          locationName,
          hourlyForecast,
          hourlyCount: Array.isArray(hourlyForecast) ? hourlyForecast.length : 0,
        };
      })()`,
      timeout: 15_000,
    },
    `${context.toolId}:${action}: extract hourly weather`,
    25_000
  ).catch(() => ({}));
  const extracted = parsePayload(extractionResult) || {};

  const resolvedUrl =
    toNonEmptyString(extracted?.url) ?? toNonEmptyString(navResult?.url) ?? targetUrl;
  const resolvedTitle =
    toNonEmptyString(extracted?.title) ?? toNonEmptyString(navResult?.title);
  const isNotFound = looksLikeNotFound(resolvedUrl, resolvedTitle);
  const hourlyForecast = Array.isArray(extracted?.hourlyForecast)
    ? extracted.hourlyForecast
    : [];
  const locationName = toNonEmptyString(extracted?.locationName);
  const hasHourlyForecast = hourlyForecast.length > 0;
  const extractionError = !hasHourlyForecast
    ? 'Could not extract hour-by-hour weather for the current location.'
    : undefined;

  const output: GeneratedActionResult = {
    success: !isNotFound && hasHourlyForecast,
    action,
    ...(query ? { query } : {}),
    url: resolvedUrl,
    title: resolvedTitle,
    ...(resolvedTarget.tabId !== undefined ? { tabId: String(resolvedTarget.tabId) } : {}),
    appId: resolvedTarget.appId,
    data: {
      ...(locationName ? { location: locationName } : {}),
      hourlyForecast,
      hourlyCount: hourlyForecast.length,
    },
    ...(toNonEmptyString(navResult?.capturePath) ? { capturePath: navResult.capturePath } : {}),
    ...(toNonEmptyString(navResult?.screenshotPath)
      ? { screenshotPath: navResult.screenshotPath }
      : {}),
    ...(!isNotFound && extractionError
      ? { error: extractionError }
      : isNotFound
        ? { error: `Weather.com returned a not-found page for query${query ? ` "${query}"` : ''}.` }
        : {}),
  };

  if (context.input.returnView === true) {
    const viewResponse = await runTool({
      toolName: 'p1_desktop',
      args: { action: 'view', appId: resolvedTarget.appId },
      reason: `${context.toolId}:${action}: capture desktop view`,
      timeoutMs: 20_000,
      hiddenFromConversation: true,
    }).catch(() => null);
    const view = viewResponse ? unwrapToolResult(viewResponse) : null;
    const firstWindow = Array.isArray(view?.windows) ? view.windows[0] : undefined;
    const vision = firstWindow?.vision || view?.vision;
    output.view = {
      indexPath: toNonEmptyString(vision?.indexPath),
      indexUri: toNonEmptyString(vision?.indexUri),
    };
  }

  return output;
};
