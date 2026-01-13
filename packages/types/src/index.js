'use strict';
/**
 * @aglit-ai/types
 * Shared TypeScript types for Aglit AI
 */
const __createBinding =
  (this && this.__createBinding) ||
  (Object.create
    ? function (o, m, k, k2) {
        if (k2 === undefined) k2 = k;
        let desc = Object.getOwnPropertyDescriptor(m, k);
        if (!desc || ('get' in desc ? !m.__esModule : desc.writable || desc.configurable)) {
          desc = {
            enumerable: true,
            get: function () {
              return m[k];
            },
          };
        }
        Object.defineProperty(o, k2, desc);
      }
    : function (o, m, k, k2) {
        if (k2 === undefined) k2 = k;
        o[k2] = m[k];
      });
const __setModuleDefault =
  (this && this.__setModuleDefault) ||
  (Object.create
    ? function (o, v) {
        Object.defineProperty(o, 'default', { enumerable: true, value: v });
      }
    : function (o, v) {
        o['default'] = v;
      });
const __exportStar =
  (this && this.__exportStar) ||
  function (m, exports) {
    for (const p in m)
      if (p !== 'default' && !Object.prototype.hasOwnProperty.call(exports, p))
        __createBinding(exports, m, p);
  };
const __importStar =
  (this && this.__importStar) ||
  (function () {
    let ownKeys = function (o) {
      ownKeys =
        Object.getOwnPropertyNames ||
        function (o) {
          const ar = [];
          for (const k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
          return ar;
        };
      return ownKeys(o);
    };
    return function (mod) {
      if (mod && mod.__esModule) return mod;
      const result = {};
      if (mod != null)
        for (let k = ownKeys(mod), i = 0; i < k.length; i++)
          if (k[i] !== 'default') __createBinding(result, mod, k[i]);
      __setModuleDefault(result, mod);
      return result;
    };
  })();
Object.defineProperty(exports, '__esModule', { value: true });
exports.TOOL_ICON_IMAGE =
  exports.TOOL_ICON_TOOL_UPDATE =
  exports.TOOL_ICON_SYSTEM =
  exports.TOOL_ICON_AGENT =
  exports.TOOL_ICON_APP =
  exports.TOOL_ICON_FILE =
  exports.TOOL_ICON_DESKTOP =
  exports.TOOL_ICON_TERMINAL_PROFILE =
  exports.TOOL_ICON_TERMINAL =
  exports.TOOL_ICON_BROWSER_PROFILE =
  exports.TOOL_ICON_BROWSER =
  exports.SYSTEM_TOOLS =
  exports.isAlwaysEnabledTool =
  exports.isFinalizationTool =
  exports.ALWAYS_ENABLED_TOOL_IDS =
  exports.TODO_TOOL_IDS =
  exports.FINALIZE_TOOL_ID =
  exports.DEFAULT_WORKFLOW_CONTEXT_ENV =
  exports.ChatApi =
  exports.PUBLIC_ROUTES =
  exports.USER_ROUTES =
  exports.BASE_ROUTES =
  exports.CHAT_API_ENDPOINTS =
  exports.ChatApiEndpoint =
  exports.DEFAULT_NEW_AGENT_VOICE_ID =
  exports.DEFAULT_NEW_AGENT_AVATAR_ID =
  exports.ROOT_AGENT_AVATAR_ID =
  exports.getAvatarForNewAgent =
  exports.getDefaultAvatarScene =
  exports.getAvatarScene =
  exports.getDefaultAvatarModel =
  exports.getAvatarModel =
  exports.AVATAR_SCENES =
  exports.AVATAR_MODELS =
  exports.getDefaultSTTModel =
  exports.getSTTModels =
  exports.STT_MODELS =
  exports.getDefaultTTSModel =
  exports.getTTSModels =
  exports.TTS_MODELS =
  exports.normalizeSessionProvider =
  exports.providerDisplayLabel =
  exports.normalizeProviderInput =
  exports.getProviderLogoFile =
  exports.getDefaultVisionModel =
  exports.getVisionModels =
  exports.getDefaultModel =
  exports.getProviderModels =
  exports.PROVIDER_LOGO_FILES =
  exports.PROVIDER_MODELS =
    void 0;
exports.getRoutesForContext =
  exports.matchRoute =
  exports.buildChatApiPath =
  exports.CHAT_API_ROUTE_DEFS =
  exports.REMOTE_ACCESS_PREFIXES =
  exports.REMOTE_ACCESS_BASE_PATH =
  exports.resolveToolIcon =
  exports.deriveToolIcon =
  exports.TOOL_CATEGORY_ICONS =
  exports.TOOL_ICON_CODE_DEBUGGER =
  exports.TOOL_ICON_ASSET =
  exports.TOOL_ICON_DEBUGGER =
    void 0;
// Provider types and helpers (Provider & ProviderModelSettings types come from tool-schemas)
const provider_types_1 = require('./provider-types');
Object.defineProperty(exports, 'PROVIDER_MODELS', {
  enumerable: true,
  get: function () {
    return provider_types_1.PROVIDER_MODELS;
  },
});
Object.defineProperty(exports, 'PROVIDER_LOGO_FILES', {
  enumerable: true,
  get: function () {
    return provider_types_1.PROVIDER_LOGO_FILES;
  },
});
Object.defineProperty(exports, 'getProviderModels', {
  enumerable: true,
  get: function () {
    return provider_types_1.getProviderModels;
  },
});
Object.defineProperty(exports, 'getDefaultModel', {
  enumerable: true,
  get: function () {
    return provider_types_1.getDefaultModel;
  },
});
Object.defineProperty(exports, 'getVisionModels', {
  enumerable: true,
  get: function () {
    return provider_types_1.getVisionModels;
  },
});
Object.defineProperty(exports, 'getDefaultVisionModel', {
  enumerable: true,
  get: function () {
    return provider_types_1.getDefaultVisionModel;
  },
});
Object.defineProperty(exports, 'getProviderLogoFile', {
  enumerable: true,
  get: function () {
    return provider_types_1.getProviderLogoFile;
  },
});
Object.defineProperty(exports, 'normalizeProviderInput', {
  enumerable: true,
  get: function () {
    return provider_types_1.normalizeProviderInput;
  },
});
Object.defineProperty(exports, 'providerDisplayLabel', {
  enumerable: true,
  get: function () {
    return provider_types_1.providerDisplayLabel;
  },
});
Object.defineProperty(exports, 'normalizeSessionProvider', {
  enumerable: true,
  get: function () {
    return provider_types_1.normalizeSessionProvider;
  },
});
// TTS types and helpers
Object.defineProperty(exports, 'TTS_MODELS', {
  enumerable: true,
  get: function () {
    return provider_types_1.TTS_MODELS;
  },
});
Object.defineProperty(exports, 'getTTSModels', {
  enumerable: true,
  get: function () {
    return provider_types_1.getTTSModels;
  },
});
Object.defineProperty(exports, 'getDefaultTTSModel', {
  enumerable: true,
  get: function () {
    return provider_types_1.getDefaultTTSModel;
  },
});
// STT types and helpers
Object.defineProperty(exports, 'STT_MODELS', {
  enumerable: true,
  get: function () {
    return provider_types_1.STT_MODELS;
  },
});
Object.defineProperty(exports, 'getSTTModels', {
  enumerable: true,
  get: function () {
    return provider_types_1.getSTTModels;
  },
});
Object.defineProperty(exports, 'getDefaultSTTModel', {
  enumerable: true,
  get: function () {
    return provider_types_1.getDefaultSTTModel;
  },
});
// Avatar types and helpers
Object.defineProperty(exports, 'AVATAR_MODELS', {
  enumerable: true,
  get: function () {
    return provider_types_1.AVATAR_MODELS;
  },
});
Object.defineProperty(exports, 'AVATAR_SCENES', {
  enumerable: true,
  get: function () {
    return provider_types_1.AVATAR_SCENES;
  },
});
Object.defineProperty(exports, 'getAvatarModel', {
  enumerable: true,
  get: function () {
    return provider_types_1.getAvatarModel;
  },
});
Object.defineProperty(exports, 'getDefaultAvatarModel', {
  enumerable: true,
  get: function () {
    return provider_types_1.getDefaultAvatarModel;
  },
});
Object.defineProperty(exports, 'getAvatarScene', {
  enumerable: true,
  get: function () {
    return provider_types_1.getAvatarScene;
  },
});
Object.defineProperty(exports, 'getDefaultAvatarScene', {
  enumerable: true,
  get: function () {
    return provider_types_1.getDefaultAvatarScene;
  },
});
Object.defineProperty(exports, 'getAvatarForNewAgent', {
  enumerable: true,
  get: function () {
    return provider_types_1.getAvatarForNewAgent;
  },
});
// Avatar constants
Object.defineProperty(exports, 'ROOT_AGENT_AVATAR_ID', {
  enumerable: true,
  get: function () {
    return provider_types_1.ROOT_AGENT_AVATAR_ID;
  },
});
Object.defineProperty(exports, 'DEFAULT_NEW_AGENT_AVATAR_ID', {
  enumerable: true,
  get: function () {
    return provider_types_1.DEFAULT_NEW_AGENT_AVATAR_ID;
  },
});
Object.defineProperty(exports, 'DEFAULT_NEW_AGENT_VOICE_ID', {
  enumerable: true,
  get: function () {
    return provider_types_1.DEFAULT_NEW_AGENT_VOICE_ID;
  },
});
// Agent types
__exportStar(require('./agent-types'), exports);
__exportStar(require('./intro-phrase-assets'), exports);
__exportStar(require('./generated/desktop-api-types'), exports);
// Endpoint constants and route lists (runtime values)
const chat_api_types_1 = require('./generated/chat-api-types');
Object.defineProperty(exports, 'ChatApiEndpoint', {
  enumerable: true,
  get: function () {
    return chat_api_types_1.ChatApiEndpoint;
  },
});
Object.defineProperty(exports, 'CHAT_API_ENDPOINTS', {
  enumerable: true,
  get: function () {
    return chat_api_types_1.CHAT_API_ENDPOINTS;
  },
});
Object.defineProperty(exports, 'BASE_ROUTES', {
  enumerable: true,
  get: function () {
    return chat_api_types_1.BASE_ROUTES;
  },
});
Object.defineProperty(exports, 'USER_ROUTES', {
  enumerable: true,
  get: function () {
    return chat_api_types_1.USER_ROUTES;
  },
});
Object.defineProperty(exports, 'PUBLIC_ROUTES', {
  enumerable: true,
  get: function () {
    return chat_api_types_1.PUBLIC_ROUTES;
  },
});
// Re-export Chat API types under namespace for full access
exports.ChatApi = __importStar(require('./generated/chat-api-types'));
__exportStar(require('./generated/tool-builder-input'), exports);
__exportStar(require('./generated/tool-ids'), exports);
__exportStar(require('./generated/tool-schemas'), exports);
__exportStar(require('./generated/docs-examples'), exports);
__exportStar(require('./docs/docs-examples'), exports);
const task_types_1 = require('./task-types');
Object.defineProperty(exports, 'DEFAULT_WORKFLOW_CONTEXT_ENV', {
  enumerable: true,
  get: function () {
    return task_types_1.DEFAULT_WORKFLOW_CONTEXT_ENV;
  },
});
// Drive types
__exportStar(require('./drive-types'), exports);
// Terminal types
__exportStar(require('./terminal-types'), exports);
// Message types (primary for ChatMessage)
__exportStar(require('./message-types'), exports);
const tool_types_1 = require('./tool-types');
Object.defineProperty(exports, 'FINALIZE_TOOL_ID', {
  enumerable: true,
  get: function () {
    return tool_types_1.FINALIZE_TOOL_ID;
  },
});
Object.defineProperty(exports, 'TODO_TOOL_IDS', {
  enumerable: true,
  get: function () {
    return tool_types_1.TODO_TOOL_IDS;
  },
});
Object.defineProperty(exports, 'ALWAYS_ENABLED_TOOL_IDS', {
  enumerable: true,
  get: function () {
    return tool_types_1.ALWAYS_ENABLED_TOOL_IDS;
  },
});
Object.defineProperty(exports, 'isFinalizationTool', {
  enumerable: true,
  get: function () {
    return tool_types_1.isFinalizationTool;
  },
});
Object.defineProperty(exports, 'isAlwaysEnabledTool', {
  enumerable: true,
  get: function () {
    return tool_types_1.isAlwaysEnabledTool;
  },
});
Object.defineProperty(exports, 'SYSTEM_TOOLS', {
  enumerable: true,
  get: function () {
    return tool_types_1.SYSTEM_TOOLS;
  },
});
// Tool category icons
Object.defineProperty(exports, 'TOOL_ICON_BROWSER', {
  enumerable: true,
  get: function () {
    return tool_types_1.TOOL_ICON_BROWSER;
  },
});
Object.defineProperty(exports, 'TOOL_ICON_BROWSER_PROFILE', {
  enumerable: true,
  get: function () {
    return tool_types_1.TOOL_ICON_BROWSER_PROFILE;
  },
});
Object.defineProperty(exports, 'TOOL_ICON_TERMINAL', {
  enumerable: true,
  get: function () {
    return tool_types_1.TOOL_ICON_TERMINAL;
  },
});
Object.defineProperty(exports, 'TOOL_ICON_TERMINAL_PROFILE', {
  enumerable: true,
  get: function () {
    return tool_types_1.TOOL_ICON_TERMINAL_PROFILE;
  },
});
Object.defineProperty(exports, 'TOOL_ICON_DESKTOP', {
  enumerable: true,
  get: function () {
    return tool_types_1.TOOL_ICON_DESKTOP;
  },
});
Object.defineProperty(exports, 'TOOL_ICON_FILE', {
  enumerable: true,
  get: function () {
    return tool_types_1.TOOL_ICON_FILE;
  },
});
Object.defineProperty(exports, 'TOOL_ICON_APP', {
  enumerable: true,
  get: function () {
    return tool_types_1.TOOL_ICON_APP;
  },
});
Object.defineProperty(exports, 'TOOL_ICON_AGENT', {
  enumerable: true,
  get: function () {
    return tool_types_1.TOOL_ICON_AGENT;
  },
});
Object.defineProperty(exports, 'TOOL_ICON_SYSTEM', {
  enumerable: true,
  get: function () {
    return tool_types_1.TOOL_ICON_SYSTEM;
  },
});
Object.defineProperty(exports, 'TOOL_ICON_TOOL_UPDATE', {
  enumerable: true,
  get: function () {
    return tool_types_1.TOOL_ICON_TOOL_UPDATE;
  },
});
Object.defineProperty(exports, 'TOOL_ICON_IMAGE', {
  enumerable: true,
  get: function () {
    return tool_types_1.TOOL_ICON_IMAGE;
  },
});
Object.defineProperty(exports, 'TOOL_ICON_DEBUGGER', {
  enumerable: true,
  get: function () {
    return tool_types_1.TOOL_ICON_DEBUGGER;
  },
});
Object.defineProperty(exports, 'TOOL_ICON_ASSET', {
  enumerable: true,
  get: function () {
    return tool_types_1.TOOL_ICON_ASSET;
  },
});
Object.defineProperty(exports, 'TOOL_ICON_CODE_DEBUGGER', {
  enumerable: true,
  get: function () {
    return tool_types_1.TOOL_ICON_CODE_DEBUGGER;
  },
});
Object.defineProperty(exports, 'TOOL_CATEGORY_ICONS', {
  enumerable: true,
  get: function () {
    return tool_types_1.TOOL_CATEGORY_ICONS;
  },
});
Object.defineProperty(exports, 'deriveToolIcon', {
  enumerable: true,
  get: function () {
    return tool_types_1.deriveToolIcon;
  },
});
Object.defineProperty(exports, 'resolveToolIcon', {
  enumerable: true,
  get: function () {
    return tool_types_1.resolveToolIcon;
  },
});
// Tool-specific types
__exportStar(require('./tools/auth'), exports);
__exportStar(require('./tools/setup'), exports);
__exportStar(require('./tools/tools'), exports);
// Note: tool-schemas already exported above (line 34)
// User types
__exportStar(require('./user-types'), exports);
// Subdomain types
__exportStar(require('./subdomain-types'), exports);
// Remote access routes (generated from OpenAPI schemas)
const chat_api_types_2 = require('./generated/chat-api-types');
Object.defineProperty(exports, 'REMOTE_ACCESS_BASE_PATH', {
  enumerable: true,
  get: function () {
    return chat_api_types_2.REMOTE_ACCESS_BASE_PATH;
  },
});
Object.defineProperty(exports, 'REMOTE_ACCESS_PREFIXES', {
  enumerable: true,
  get: function () {
    return chat_api_types_2.REMOTE_ACCESS_PREFIXES;
  },
});
Object.defineProperty(exports, 'CHAT_API_ROUTE_DEFS', {
  enumerable: true,
  get: function () {
    return chat_api_types_2.CHAT_API_ROUTE_DEFS;
  },
});
Object.defineProperty(exports, 'buildChatApiPath', {
  enumerable: true,
  get: function () {
    return chat_api_types_2.buildChatApiPath;
  },
});
Object.defineProperty(exports, 'matchRoute', {
  enumerable: true,
  get: function () {
    return chat_api_types_2.matchRoute;
  },
});
Object.defineProperty(exports, 'getRoutesForContext', {
  enumerable: true,
  get: function () {
    return chat_api_types_2.getRoutesForContext;
  },
});
// Subscription types
__exportStar(require('./subscription-types'), exports);
// Security types
__exportStar(require('./security-types'), exports);
__exportStar(require('./security/cors'), exports);
// Storage types
__exportStar(require('./storage-types'), exports);
// Memory types (app and website memories)
__exportStar(require('./memory/entity-memory-types'), exports);
// HTML templates
__exportStar(require('./html-templates'), exports);
// Shared defaults
__exportStar(require('./defaults/agent-profiles'), exports);
__exportStar(require('./defaults/browser-profiles'), exports);
__exportStar(require('./defaults/container-profiles'), exports);
__exportStar(require('./defaults/desktop-app-profiles'), exports);
__exportStar(require('./defaults/terminal-profiles'), exports);
__exportStar(require('./defaults/strings'), exports);
__exportStar(require('./docs/docs-examples'), exports);
__exportStar(require('./root-agent-contexts'), exports);
__exportStar(require('./example-phrase-filterer'), exports);
__exportStar(require('./chat-api-client'), exports);
// Session-based chat history types (includes todo types)
__exportStar(require('./session-chat-types'), exports);
// Live stream + interaction types
__exportStar(require('./stream-interaction-types'), exports);
__exportStar(require('./live-stream-types'), exports);
__exportStar(require('./avatar-types'), exports);
// Remote access error constants
__exportStar(require('./remote-access-errors'), exports);
// Agent validation utilities
__exportStar(require('./validation/agent-validation'), exports);
// Tool validation utilities
__exportStar(require('./validation/tool-validation'), exports);
// Internationalization (i18n) - centralized translations and language utilities
__exportStar(require('./i18n'), exports);
