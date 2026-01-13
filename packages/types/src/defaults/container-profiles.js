'use strict';
const __importDefault =
  (this && this.__importDefault) ||
  function (mod) {
    return mod && mod.__esModule ? mod : { default: mod };
  };
Object.defineProperty(exports, '__esModule', { value: true });
exports.MANAGED_CONTAINER_PROFILE_DEFINITIONS =
  exports.MANAGED_CONTAINER_PROFILES =
  exports.DEFAULT_CONTAINER_PROFILE_IDS =
    void 0;
const container_profiles_generated_json_1 = __importDefault(
  require('./generated/container-profiles.generated.json')
);
exports.DEFAULT_CONTAINER_PROFILE_IDS = {
  // TODO: Add default container profile IDs
};
const GENERATED_CONTAINER_PROFILES = Array.isArray(container_profiles_generated_json_1.default)
  ? container_profiles_generated_json_1.default
  : [];
exports.MANAGED_CONTAINER_PROFILES = [
  // TODO: Add managed container profiles
  ...GENERATED_CONTAINER_PROFILES,
];
exports.MANAGED_CONTAINER_PROFILE_DEFINITIONS = exports.MANAGED_CONTAINER_PROFILES;
