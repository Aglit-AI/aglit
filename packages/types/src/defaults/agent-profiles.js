'use strict';
const __importDefault =
  (this && this.__importDefault) ||
  function (mod) {
    return mod && mod.__esModule ? mod : { default: mod };
  };
Object.defineProperty(exports, '__esModule', { value: true });
exports.MANAGED_AGENT_PROFILES = void 0;
const agents_generated_json_1 = __importDefault(require('./generated/agents.generated.json'));
const GENERATED_AGENT_PROFILES = Array.isArray(agents_generated_json_1.default)
  ? agents_generated_json_1.default
  : [];
/**
 * Managed agent profiles - these are default agents that come bundled with the app.
 *
 * NOTE: Default agents have been moved to the @aglit-ai/published-agents package
 * and are now deployed via the public API instead of being bundled in the app.
 * Only generated profiles from local development are included here.
 */
exports.MANAGED_AGENT_PROFILES = [...GENERATED_AGENT_PROFILES];
