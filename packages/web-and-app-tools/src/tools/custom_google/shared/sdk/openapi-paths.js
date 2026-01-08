"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.TOOLS_API_OPENAPI_PATH = exports.DESKTOP_API_OPENAPI_PATH = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
function resolveSchema(relativeName) {
    const pkgPath = `@aglit-ai/types/schema/${relativeName}`;
    try {
        return require.resolve(pkgPath);
    }
    catch {
        const fallback = path_1.default.resolve(__dirname, '..', '..', 'types', 'schema', relativeName);
        if (fs_1.default.existsSync(fallback)) {
            return fallback;
        }
        throw new Error(`Cannot resolve ${pkgPath} or fallback ${fallback}`);
    }
}
exports.DESKTOP_API_OPENAPI_PATH = resolveSchema('api.openapi.yaml');
exports.TOOLS_API_OPENAPI_PATH = resolveSchema('tools-api.openapi.yaml');
