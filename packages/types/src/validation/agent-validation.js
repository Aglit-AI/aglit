'use strict';
/**
 * Agent Validation Module
 *
 * Shared validation and sanitization for agent metadata.
 * Used by both public-api and desktop-app to ensure consistent security.
 */
Object.defineProperty(exports, '__esModule', { value: true });
exports.containsXSS = containsXSS;
exports.sanitizeString = sanitizeString;
exports.sanitizeUrl = sanitizeUrl;
exports.validateIdentifier = validateIdentifier;
exports.validateDisplayString = validateDisplayString;
exports.validateStringArray = validateStringArray;
exports.validateOrigin = validateOrigin;
exports.validatePictureUrl = validatePictureUrl;
exports.validateAgentInfo = validateAgentInfo;
exports.extractPublishableInfo = extractPublishableInfo;
const tool_validation_1 = require('./tool-validation');
// Maximum field lengths
const MAX_AGENT_ID_LENGTH = 128;
const MAX_NAME_LENGTH = 256;
const MAX_SHORT_DESCRIPTION_LENGTH = 500;
const MAX_SYSTEM_PROMPT_LENGTH = 50000;
// Note: Tool ID length is imported from tool-validation.ts (TOOL_ID_MAX_LENGTH = 50)
const MAX_TOOL_COUNT = 200;
const MAX_EXAMPLE_PHRASE_LENGTH = 200; // Increased from 50 to allow longer examples
const MAX_EXAMPLE_COUNT = 20;
const MAX_INTRO_PHRASE_LENGTH = 200;
const MAX_INTRO_COUNT = 10;
const MAX_CATEGORY_LENGTH = 64;
const MAX_CATEGORY_COUNT = 10;
const MAX_PROFILE_NAME_LENGTH = 128;
const MAX_PROFILE_DESCRIPTION_LENGTH = 500;
const MAX_ORIGIN_LENGTH = 256;
const MAX_ORIGINS_COUNT = 100;
const MAX_PICTURE_URL_LENGTH = 2048;
// Patterns for validation
// Allow alphanumeric, hyphens, underscores, and dots for identifiers (dots needed for profile IDs like "imported.xxx")
const SAFE_ID_PATTERN = /^[a-zA-Z0-9_.-]+$/;
// Detect potential XSS/injection patterns
const DANGEROUS_PATTERNS = [
  /<script[\s>]/i,
  /javascript:/i,
  /on\w+\s*=/i, // onclick=, onload=, etc.
  /<iframe/i,
  /<object/i,
  /<embed/i,
  /<link[^>]*href/i,
  /data:text\/html/i,
  /vbscript:/i,
  /expression\s*\(/i,
  /url\s*\(/i,
];
/**
 * Check if a string contains potential XSS patterns
 */
function containsXSS(value) {
  return DANGEROUS_PATTERNS.some(pattern => pattern.test(value));
}
/**
 * Sanitize a string by removing or escaping dangerous characters
 */
function sanitizeString(value, maxLength) {
  if (!value) return '';
  // Trim and limit length
  let sanitized = value.trim().slice(0, maxLength);
  // Escape HTML entities
  sanitized = sanitized
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
  return sanitized;
}
/**
 * Sanitize a URL without HTML escaping.
 */
function sanitizeUrl(value, maxLength) {
  if (!value) return '';
  return value.trim().slice(0, maxLength);
}
/**
 * Validate an identifier (agentId, toolId, profileId)
 */
function validateIdentifier(value, fieldName, maxLength, required = true) {
  if (!value || !value.trim()) {
    if (required) {
      return { field: fieldName, message: `${fieldName} is required`, code: 'REQUIRED' };
    }
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    return {
      field: fieldName,
      message: `${fieldName} exceeds maximum length of ${maxLength} characters`,
      code: 'TOO_LONG',
    };
  }
  if (!SAFE_ID_PATTERN.test(trimmed)) {
    return {
      field: fieldName,
      message: `${fieldName} contains invalid characters. Only alphanumeric, hyphens, and underscores are allowed.`,
      code: 'INVALID_CHARS',
    };
  }
  return null;
}
/**
 * Validate a display string (name, description, system prompt)
 */
function validateDisplayString(value, fieldName, maxLength, required = false) {
  if (!value || !value.trim()) {
    if (required) {
      return { field: fieldName, message: `${fieldName} is required`, code: 'REQUIRED' };
    }
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    return {
      field: fieldName,
      message: `${fieldName} exceeds maximum length of ${maxLength} characters`,
      code: 'TOO_LONG',
    };
  }
  if (containsXSS(trimmed)) {
    return {
      field: fieldName,
      message: `${fieldName} contains potentially dangerous content`,
      code: 'XSS_DETECTED',
    };
  }
  return null;
}
/**
 * Validate an array of strings
 */
function validateStringArray(
  values,
  fieldName,
  maxItemLength,
  maxCount,
  itemValidator = () => null
) {
  const errors = [];
  if (!values || !Array.isArray(values)) {
    return errors;
  }
  if (values.length > maxCount) {
    errors.push({
      field: fieldName,
      message: `${fieldName} exceeds maximum count of ${maxCount} items`,
      code: 'TOO_LONG',
    });
    return errors;
  }
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (typeof value !== 'string') {
      errors.push({
        field: `${fieldName}[${i}]`,
        message: `${fieldName}[${i}] must be a string`,
        code: 'INVALID_FORMAT',
      });
      continue;
    }
    if (value.length > maxItemLength) {
      errors.push({
        field: `${fieldName}[${i}]`,
        message: `${fieldName}[${i}] exceeds maximum length of ${maxItemLength} characters`,
        code: 'TOO_LONG',
      });
    }
    const customError = itemValidator(value, i);
    if (customError) {
      errors.push(customError);
    }
  }
  return errors;
}
/**
 * Validate a URL/origin string
 */
function validateOrigin(value, index) {
  // Allow wildcards in origins (e.g., https://*.example.com/*)
  const originPattern = /^https?:\/\/[a-zA-Z0-9*._-]+(:[0-9]+)?(\/[a-zA-Z0-9*._/-]*)?$/;
  if (!originPattern.test(value)) {
    return {
      field: `allowedOrigins[${index}]`,
      message: `Invalid origin format: ${value.slice(0, 50)}`,
      code: 'INVALID_FORMAT',
    };
  }
  return null;
}
/**
 * Validate a picture URL (must be http/https).
 */
function validatePictureUrl(value) {
  if (!value) return null;
  const trimmed = value.trim();
  if (trimmed.length > MAX_PICTURE_URL_LENGTH) {
    return {
      field: 'picture',
      message: `picture exceeds maximum length of ${MAX_PICTURE_URL_LENGTH} characters`,
      code: 'TOO_LONG',
    };
  }
  if (containsXSS(trimmed)) {
    return {
      field: 'picture',
      message: 'picture contains potentially unsafe content',
      code: 'XSS_DETECTED',
    };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return {
        field: 'picture',
        message: 'picture must be an http or https URL',
        code: 'INVALID_FORMAT',
      };
    }
  } catch {
    return {
      field: 'picture',
      message: 'picture must be a valid URL',
      code: 'INVALID_FORMAT',
    };
  }
  return null;
}
/**
 * Validate publishable agent info
 */
function validateAgentInfo(info) {
  const errors = [];
  // Required fields
  const agentIdError = validateIdentifier(info.agentId, 'agentId', MAX_AGENT_ID_LENGTH, true);
  if (agentIdError) errors.push(agentIdError);
  const nameError = validateDisplayString(info.name, 'name', MAX_NAME_LENGTH, true);
  if (nameError) errors.push(nameError);
  const ownerIdError = validateIdentifier(info.ownerId, 'ownerId', MAX_AGENT_ID_LENGTH, true);
  if (ownerIdError) errors.push(ownerIdError);
  // Optional fields
  const shortDescError = validateDisplayString(
    info.shortDescription,
    'shortDescription',
    MAX_SHORT_DESCRIPTION_LENGTH
  );
  if (shortDescError) errors.push(shortDescError);
  const systemPromptError = validateDisplayString(
    info.systemPrompt,
    'systemPrompt',
    MAX_SYSTEM_PROMPT_LENGTH
  );
  if (systemPromptError) errors.push(systemPromptError);
  const pictureError = validatePictureUrl(info.picture);
  if (pictureError) errors.push(pictureError);
  // Tool IDs - validate format (p1_, custom_, mcp_ prefixes with Go-like naming)
  if (info.toolIds) {
    const toolErrors = validateStringArray(
      info.toolIds,
      'toolIds',
      tool_validation_1.MAX_TOOL_ID_LENGTH,
      MAX_TOOL_COUNT,
      (value, i) => {
        const result = (0, tool_validation_1.validateToolId)(value);
        if (!result.valid) {
          return {
            field: `toolIds[${i}]`,
            message: result.error || 'Invalid tool ID format',
            code: 'INVALID_FORMAT',
          };
        }
        return null;
      }
    );
    errors.push(...toolErrors);
  }
  // Categories
  if (info.categories) {
    const categoryErrors = validateStringArray(
      info.categories,
      'categories',
      MAX_CATEGORY_LENGTH,
      MAX_CATEGORY_COUNT
    );
    errors.push(...categoryErrors);
  }
  // Example phrases
  if (info.examplePhrases) {
    if (info.examplePhrases.length > MAX_EXAMPLE_COUNT) {
      errors.push({
        field: 'examplePhrases',
        message: `examplePhrases exceeds maximum count of ${MAX_EXAMPLE_COUNT}`,
        code: 'TOO_LONG',
      });
    } else {
      for (let i = 0; i < info.examplePhrases.length; i++) {
        const phrase = info.examplePhrases[i];
        if (phrase && phrase.phrase) {
          const phraseError = validateDisplayString(
            phrase.phrase,
            `examplePhrases[${i}].phrase`,
            MAX_EXAMPLE_PHRASE_LENGTH
          );
          if (phraseError) errors.push(phraseError);
        }
      }
    }
  }
  // Introduction phrases
  if (info.introductionPhrases) {
    if (info.introductionPhrases.length > MAX_INTRO_COUNT) {
      errors.push({
        field: 'introductionPhrases',
        message: `introductionPhrases exceeds maximum count of ${MAX_INTRO_COUNT}`,
        code: 'TOO_LONG',
      });
    } else {
      for (let i = 0; i < info.introductionPhrases.length; i++) {
        const phrase = info.introductionPhrases[i];
        if (phrase) {
          const phraseError = validateDisplayString(
            phrase,
            `introductionPhrases[${i}]`,
            MAX_INTRO_PHRASE_LENGTH
          );
          if (phraseError) errors.push(phraseError);
        }
      }
    }
  }
  // Security config
  if (info.securityConfig) {
    const { browserProfileId, terminalProfileId, desktopAppProfileId } = info.securityConfig;
    if (browserProfileId) {
      const err = validateIdentifier(
        browserProfileId,
        'browserProfileId',
        MAX_AGENT_ID_LENGTH,
        false
      );
      if (err) errors.push(err);
    }
    if (terminalProfileId) {
      const err = validateIdentifier(
        terminalProfileId,
        'terminalProfileId',
        MAX_AGENT_ID_LENGTH,
        false
      );
      if (err) errors.push(err);
    }
    if (desktopAppProfileId) {
      const err = validateIdentifier(
        desktopAppProfileId,
        'desktopAppProfileId',
        MAX_AGENT_ID_LENGTH,
        false
      );
      if (err) errors.push(err);
    }
  }
  // Browser profile
  if (info.browserProfile) {
    const nameErr = validateDisplayString(
      info.browserProfile.name,
      'browserProfile.name',
      MAX_PROFILE_NAME_LENGTH
    );
    if (nameErr) errors.push(nameErr);
    const descErr = validateDisplayString(
      info.browserProfile.description,
      'browserProfile.description',
      MAX_PROFILE_DESCRIPTION_LENGTH
    );
    if (descErr) errors.push(descErr);
    if (info.browserProfile.allowedOrigins) {
      const originErrors = validateStringArray(
        info.browserProfile.allowedOrigins,
        'browserProfile.allowedOrigins',
        MAX_ORIGIN_LENGTH,
        MAX_ORIGINS_COUNT,
        validateOrigin
      );
      errors.push(...originErrors);
    }
  }
  // Terminal profile
  if (info.terminalProfile) {
    const nameErr = validateDisplayString(
      info.terminalProfile.name,
      'terminalProfile.name',
      MAX_PROFILE_NAME_LENGTH
    );
    if (nameErr) errors.push(nameErr);
    const descErr = validateDisplayString(
      info.terminalProfile.description,
      'terminalProfile.description',
      MAX_PROFILE_DESCRIPTION_LENGTH
    );
    if (descErr) errors.push(descErr);
  }
  // Desktop app profile
  if (info.desktopAppProfile) {
    const nameErr = validateDisplayString(
      info.desktopAppProfile.name,
      'desktopAppProfile.name',
      MAX_PROFILE_NAME_LENGTH
    );
    if (nameErr) errors.push(nameErr);
    const descErr = validateDisplayString(
      info.desktopAppProfile.description,
      'desktopAppProfile.description',
      MAX_PROFILE_DESCRIPTION_LENGTH
    );
    if (descErr) errors.push(descErr);
  }
  if (errors.length > 0) {
    return { valid: false, errors };
  }
  // Create sanitized version
  const sanitized = {
    agentId: info.agentId.trim(),
    name: sanitizeString(info.name, MAX_NAME_LENGTH),
    ownerId: info.ownerId.trim(),
    uploadedAt: info.uploadedAt || new Date().toISOString(),
  };
  if (info.shortDescription) {
    sanitized.shortDescription = sanitizeString(
      info.shortDescription,
      MAX_SHORT_DESCRIPTION_LENGTH
    );
  }
  if (info.systemPrompt) {
    sanitized.systemPrompt = sanitizeString(info.systemPrompt, MAX_SYSTEM_PROMPT_LENGTH);
  }
  if (info.picture) {
    sanitized.picture = sanitizeUrl(info.picture, MAX_PICTURE_URL_LENGTH);
  }
  if (info.toolIds) {
    sanitized.toolIds = info.toolIds.map(t => t.trim()).filter(t => t);
  }
  if (info.categories) {
    sanitized.categories = info.categories
      .map(c => sanitizeString(c, MAX_CATEGORY_LENGTH))
      .filter(c => c);
  }
  if (info.examplePhrases) {
    sanitized.examplePhrases = info.examplePhrases
      .filter(p => p && p.phrase)
      .map(p => ({ phrase: sanitizeString(p.phrase, MAX_EXAMPLE_PHRASE_LENGTH) }));
  }
  if (info.introductionPhrases) {
    sanitized.introductionPhrases = info.introductionPhrases
      .map(phrase => sanitizeString(phrase, MAX_INTRO_PHRASE_LENGTH))
      .filter(Boolean);
  }
  if (info.securityConfig) {
    sanitized.securityConfig = {
      browserProfileId: info.securityConfig.browserProfileId?.trim(),
      terminalProfileId: info.securityConfig.terminalProfileId?.trim(),
      desktopAppProfileId: info.securityConfig.desktopAppProfileId?.trim(),
    };
  }
  if (info.browserProfile) {
    sanitized.browserProfile = {
      name: sanitizeString(info.browserProfile.name, MAX_PROFILE_NAME_LENGTH),
      description: info.browserProfile.description
        ? sanitizeString(info.browserProfile.description, MAX_PROFILE_DESCRIPTION_LENGTH)
        : undefined,
      allowedOrigins: info.browserProfile.allowedOrigins?.slice(0, MAX_ORIGINS_COUNT),
    };
  }
  if (info.terminalProfile) {
    sanitized.terminalProfile = {
      name: sanitizeString(info.terminalProfile.name, MAX_PROFILE_NAME_LENGTH),
      description: info.terminalProfile.description
        ? sanitizeString(info.terminalProfile.description, MAX_PROFILE_DESCRIPTION_LENGTH)
        : undefined,
      allowedCommands: info.terminalProfile.allowedCommands?.slice(0, MAX_ORIGINS_COUNT),
      allowedReadDirectories: info.terminalProfile.allowedReadDirectories?.slice(
        0,
        MAX_ORIGINS_COUNT
      ),
      allowedWriteDirectories: info.terminalProfile.allowedWriteDirectories?.slice(
        0,
        MAX_ORIGINS_COUNT
      ),
    };
  }
  if (info.desktopAppProfile) {
    sanitized.desktopAppProfile = {
      name: sanitizeString(info.desktopAppProfile.name, MAX_PROFILE_NAME_LENGTH),
      description: info.desktopAppProfile.description
        ? sanitizeString(info.desktopAppProfile.description, MAX_PROFILE_DESCRIPTION_LENGTH)
        : undefined,
      allowedAppIds: info.desktopAppProfile.allowedAppIds?.slice(0, MAX_ORIGINS_COUNT),
    };
  }
  return { valid: true, errors: [], sanitized };
}
/**
 * Extract publishable info from an agent archive's agent config and profiles
 */
function extractPublishableInfo(agentConfig, profiles, ownerId, platform) {
  const info = {
    agentId: agentConfig.id,
    name: agentConfig.name || agentConfig.id,
    ownerId,
    uploadedAt: new Date().toISOString(),
  };
  if (agentConfig.shortDescription) {
    info.shortDescription = agentConfig.shortDescription;
  }
  if (agentConfig.picture) {
    info.picture = agentConfig.picture;
  }
  if (agentConfig.systemPrompt) {
    info.systemPrompt = agentConfig.systemPrompt;
  }
  if (agentConfig.toolIds) {
    info.toolIds = agentConfig.toolIds;
  }
  if (agentConfig.categories) {
    info.categories = agentConfig.categories;
  }
  if (agentConfig.examplePhrases) {
    info.examplePhrases = agentConfig.examplePhrases.map(p =>
      typeof p === 'string' ? { phrase: p } : p
    );
  }
  if (agentConfig.introductionPhrases) {
    info.introductionPhrases = agentConfig.introductionPhrases;
  }
  if (agentConfig.securityConfig) {
    info.securityConfig = agentConfig.securityConfig;
  }
  // Extract provider from providerSettings
  if (agentConfig.providerSettings?.chatProvider) {
    info.provider = agentConfig.providerSettings.chatProvider;
  } else if (agentConfig.provider) {
    info.provider = agentConfig.provider;
  }
  // Extract provider settings (chat and vision)
  if (agentConfig.providerSettings) {
    info.providerSettings = {
      chatProvider: agentConfig.providerSettings.chatProvider,
      chatModel: agentConfig.providerSettings.chatModel,
      visionProvider: agentConfig.providerSettings.visionProvider,
      visionModel: agentConfig.providerSettings.visionModel,
    };
  }
  if (agentConfig.startDirectory) {
    info.startDirectory = agentConfig.startDirectory;
  }
  // Strip URI from assets for security (don't expose local file paths)
  if (agentConfig.assets && agentConfig.assets.length > 0) {
    info.assets = agentConfig.assets.map(asset => ({
      id: asset.id,
      label: asset.label,
      type: asset.type,
      description: asset.description,
    }));
  }
  if (platform) {
    info.platform = platform;
  }
  // Extract profile summaries
  if (profiles.browserProfile) {
    info.browserProfile = {
      name: profiles.browserProfile.name,
      description: profiles.browserProfile.description,
      allowedOrigins: profiles.browserProfile.settings?.securitySettings?.allowedOrigins,
    };
  }
  if (profiles.terminalProfile) {
    info.terminalProfile = {
      name: profiles.terminalProfile.name,
      description: profiles.terminalProfile.description,
      allowedCommands: profiles.terminalProfile.settings?.securitySettings?.allowedCommands,
      allowedReadDirectories:
        profiles.terminalProfile.settings?.securitySettings?.allowedReadDirectories,
      allowedWriteDirectories:
        profiles.terminalProfile.settings?.securitySettings?.allowedWriteDirectories,
    };
  }
  if (profiles.desktopAppProfile) {
    info.desktopAppProfile = {
      name: profiles.desktopAppProfile.name,
      description: profiles.desktopAppProfile.description,
      allowedAppIds: profiles.desktopAppProfile.settings?.securitySettings?.allowedAppIds,
    };
  }
  return info;
}
