'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.ToolProvider = void 0;
exports.getLocalizedName = getLocalizedName;
exports.getLocalizedDescription = getLocalizedDescription;
/**
 * Get localized name for an entity.
 * Falls back to default name if translation not available.
 */
function getLocalizedName(entity, lang) {
  return entity.localizedName?.[lang] ?? entity.name;
}
/**
 * Get localized description for an entity.
 * Falls back to default description if translation not available.
 */
function getLocalizedDescription(entity, lang) {
  return entity.localizedDescription?.[lang] ?? entity.description;
}
class ToolProvider {}
exports.ToolProvider = ToolProvider;
