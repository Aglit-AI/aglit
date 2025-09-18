"use strict";
/**
 * @aglit-ai/types
 * Shared TypeScript types for Aglit AI
 */
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __exportStar = (this && this.__exportStar) || function(m, exports) {
    for (var p in m) if (p !== "default" && !Object.prototype.hasOwnProperty.call(exports, p)) __createBinding(exports, m, p);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PathManager = exports.SYSTEM_TOOLS = exports.ToolCategory = void 0;
// Agent types
__exportStar(require("./agent-types"), exports);
// Drive types
__exportStar(require("./drive-types"), exports);
// Terminal types
__exportStar(require("./terminal-types"), exports);
// Message types (primary for ChatMessage)
__exportStar(require("./message-types"), exports);
// Tool types from tools.ts (primary for Tool interface)
var tools_1 = require("./tools");
Object.defineProperty(exports, "ToolCategory", { enumerable: true, get: function () { return tools_1.ToolCategory; } });
// Tool execution types from tool-types.ts
var tool_types_1 = require("./tool-types");
Object.defineProperty(exports, "SYSTEM_TOOLS", { enumerable: true, get: function () { return tool_types_1.SYSTEM_TOOLS; } });
// Tool-specific types
__exportStar(require("./tools/auth"), exports);
__exportStar(require("./tools/setup"), exports);
__exportStar(require("./tools/tools"), exports);
// Path utilities
var path_utils_1 = require("./path-utils");
Object.defineProperty(exports, "PathManager", { enumerable: true, get: function () { return path_utils_1.PathManager; } });
