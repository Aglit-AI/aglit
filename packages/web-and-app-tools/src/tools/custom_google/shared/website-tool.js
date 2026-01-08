"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.runWebsiteTool = runWebsiteTool;
const args_1 = require("./args");
const runtime_1 = require("./runtime");
const DEFAULT_INSPECT_SCRIPT = `(() => {
  const normalize = value => (value || '').toString().trim().replace(/\s+/g, ' ');
  const take = (list, limit) => list.slice(0, limit);

  const links = take(Array.from(document.querySelectorAll('a[href]')), 25).map(el => ({
    text: normalize(el.getAttribute('aria-label') || el.textContent),
    href: el.href,
  }));

  const buttons = take(
    Array.from(document.querySelectorAll('button,[role="button"],input[type="button"],input[type="submit"]')),
    25
  ).map(el => ({
    text: normalize(el.getAttribute('aria-label') || el.textContent || el.getAttribute('value')),
    tag: el.tagName.toLowerCase(),
  }));

  return {
    title: document.title,
    url: location.href,
    hostname: location.hostname,
    readyState: document.readyState,
    links,
    buttons,
  };
})()`;
const resolveWebsiteInput = (raw) => ({
    url: typeof raw.url === 'string' ? raw.url : undefined,
    baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : undefined,
    website: typeof raw.website === 'string' ? raw.website : undefined,
    path: typeof raw.path === 'string' ? raw.path : undefined,
    windowId: typeof raw.windowId === 'string' ? raw.windowId : undefined,
    browserType: typeof raw.browserType === 'string' ? raw.browserType : undefined,
    displayNumber: typeof raw.displayNumber === 'number' && Number.isFinite(raw.displayNumber)
        ? raw.displayNumber
        : undefined,
    javascript: typeof raw.javascript === 'string' ? raw.javascript : undefined,
    waitMs: typeof raw.waitMs === 'number' && Number.isFinite(raw.waitMs) ? raw.waitMs : undefined,
    skipInspect: typeof raw.skipInspect === 'boolean' ? raw.skipInspect : undefined,
});
const joinUrl = (baseUrl, path) => {
    if (!path)
        return baseUrl;
    const normalizedBase = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    return `${normalizedBase}${normalizedPath}`;
};
const resolveTargetUrl = (config, input) => {
    if (input.url)
        return input.url;
    const baseUrl = input.baseUrl || config.baseUrl || (config.website ? `https://${config.website}` : '');
    if (!baseUrl) {
        throw new Error('No baseUrl or website available to build the target URL.');
    }
    return joinUrl(baseUrl, input.path);
};
const resolveWebsiteLabel = (config, input, url) => {
    if (input.website)
        return input.website;
    if (config.website)
        return config.website;
    try {
        return new URL(url).hostname;
    }
    catch {
        return url;
    }
};
async function runWebsiteTool(config) {
    const rawInput = (0, args_1.resolveToolInput)();
    const input = resolveWebsiteInput(rawInput);
    const targetUrl = resolveTargetUrl(config, input);
    const website = resolveWebsiteLabel(config, input, targetUrl);
    const navArgs = {
        action: 'navigate',
        url: targetUrl,
    };
    if (input.windowId)
        navArgs.windowId = input.windowId;
    if (input.browserType)
        navArgs.browserType = input.browserType;
    if (input.displayNumber !== undefined)
        navArgs.displayNumber = input.displayNumber;
    const navResponse = await (0, runtime_1.runTool)({
        toolName: 'p1_browser',
        args: navArgs,
        reason: `Open ${config.siteName}`,
    });
    const navResult = (0, runtime_1.unwrapToolResult)(navResponse) || {};
    const windowId = navResult.windowId || input.windowId;
    if (!windowId) {
        throw new Error('Browser windowId missing after navigation.');
    }
    if (input.waitMs) {
        await (0, runtime_1.sleep)(input.waitMs);
    }
    let pageInfo = null;
    if (!input.skipInspect) {
        const inspectResponse = await (0, runtime_1.runTool)({
            toolName: 'p1_browser',
            args: {
                action: 'execute_javascript',
                windowId,
                code: input.javascript || DEFAULT_INSPECT_SCRIPT,
            },
            reason: `Inspect ${config.siteName}`,
        });
        const inspectResult = (0, runtime_1.unwrapToolResult)(inspectResponse);
        pageInfo = inspectResult?.result ?? inspectResult;
    }
    const output = {
        success: true,
        site: config.siteName,
        website,
        url: navResult.url || targetUrl,
        title: navResult.title || pageInfo?.title || null,
        windowId,
        capturePath: navResult.capturePath || null,
        screenshotPath: navResult.screenshotPath || null,
        pageInfo,
    };
    console.log(JSON.stringify(output, null, 2));
}
