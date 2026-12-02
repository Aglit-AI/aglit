"use strict";
// =============================================================================
// Browser Remote Routes
// =============================================================================
Object.defineProperty(exports, "__esModule", { value: true });
exports.REMOTE_BROWSER_ROUTE_DEFS = exports.REMOTE_ROUTE_PATTERNS = void 0;
exports.matchRemoteBrowserRoute = matchRemoteBrowserRoute;
exports.buildRemoteBrowserRoutePath = buildRemoteBrowserRoutePath;
exports.REMOTE_ROUTE_PATTERNS = {
    tasks: '/tasks',
    projects: '/projects',
    code: '/code',
    deviceHome: '/desktop',
    deviceFileEditor: '/files',
    employeeChat: '/chats',
};
exports.REMOTE_BROWSER_ROUTE_DEFS = {
    tasks: {
        page: "tasks",
        openApiPath: "/tasks",
        expressPath: "/tasks",
        params: [],
        queryParams: ["deviceId"],
    },
    projects: {
        page: "new-chat",
        openApiPath: "/projects",
        expressPath: "/projects",
        params: [],
        queryParams: [],
    },
    code: {
        page: "new-chat",
        openApiPath: "/code",
        expressPath: "/code",
        params: [],
        queryParams: [],
    },
    deviceHome: {
        page: "new-chat",
        openApiPath: "/desktop",
        expressPath: "/desktop",
        params: [],
        queryParams: ["deviceId"],
    },
    deviceFileEditor: {
        page: "file-editor",
        openApiPath: "/files",
        expressPath: "/files",
        params: [],
        queryParams: ["deviceId"],
    },
    employeeChat: {
        page: "new-chat",
        openApiPath: "/chats",
        expressPath: "/chats",
        params: [],
        queryParams: ["employeeId", "sessionId", "deviceId"],
    },
};
const matchExpressStylePath = (expressPath, pathname) => {
    const normalizedPath = pathname.trim() || '/';
    const regexStr = expressPath
        .replace(/:[^/]+/g, '([^/]+)')
        .replace(/\//g, '\\/');
    const regex = new RegExp(`^${regexStr}$`);
    const match = normalizedPath.match(regex);
    if (!match) {
        return null;
    }
    const routeDef = Object.values(exports.REMOTE_BROWSER_ROUTE_DEFS).find(def => def.expressPath === expressPath);
    if (!routeDef) {
        return null;
    }
    const params = {};
    try {
        routeDef.params.forEach((param, index) => {
            params[param] = decodeURIComponent(match[index + 1] || '');
        });
    }
    catch {
        return null;
    }
    return params;
};
function matchRemoteBrowserRoute(pathname, search = '') {
    const normalizedPath = pathname.replace(/\/+$/, '') || '/';
    const query = typeof search === 'string' ? new URLSearchParams(search) : search;
    for (const [routeId, def] of Object.entries(exports.REMOTE_BROWSER_ROUTE_DEFS)) {
        const params = matchExpressStylePath(def.expressPath, normalizedPath);
        if (params) {
            for (const key of def.queryParams) {
                const value = query.get(key)?.trim();
                if (value)
                    params[key] = value;
            }
            return {
                routeId,
                page: def.page,
                params: params,
            };
        }
    }
    return null;
}
function buildRemoteBrowserRoutePath(routeId, params) {
    const def = exports.REMOTE_BROWSER_ROUTE_DEFS[routeId];
    let path = def.expressPath;
    for (const key of def.params) {
        const value = params[key];
        if (value === undefined || value === null || value === '') {
            throw new Error(`Missing required browser route parameter '${key}' for route '${routeId}'`);
        }
        path = path.replace(`:${key}`, encodeURIComponent(String(value)));
    }
    const query = new URLSearchParams();
    for (const key of def.queryParams) {
        const value = params[key];
        if (value)
            query.set(key, value);
    }
    const search = query.toString();
    return search ? `${path}?${search}` : path;
}
