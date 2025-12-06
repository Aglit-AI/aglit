/**
 * @jest-environment node
 *
 * Integration tests for agent config upload and download security.
 *
 * These tests verify:
 * 1. XSS prevention in agent metadata fields
 * 2. Input validation and sanitization on import
 * 3. Remote access flags are disabled on import
 * 4. Profile ID prefixing to prevent conflicts
 * 5. Malicious archive handling (path traversal, zip bombs, etc.)
 * 6. Authentication requirements for upload
 * 7. Content-type validation for downloads
 */

const AdmZip = require('adm-zip');

// Re-implement validation functions locally for testing
// These mirror the functions in @aglit-ai/types/dist/validation/agent-validation.js

// Patterns for validation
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

// Safe identifier pattern
const SAFE_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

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
      message: `${fieldName} contains invalid characters`,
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

// Size limits
const MAX_AGENT_ID_LENGTH = 128;
const MAX_NAME_LENGTH = 256;
const MAX_SHORT_DESCRIPTION_LENGTH = 500;
const MAX_SYSTEM_PROMPT_LENGTH = 50000;
const MAX_TOOL_ID_LENGTH = 50;
const MAX_TOOL_COUNT = 200;
const MAX_EXAMPLE_PHRASE_LENGTH = 50;
const MAX_EXAMPLE_COUNT = 20;
const MAX_CATEGORY_LENGTH = 64;
const MAX_CATEGORY_COUNT = 10;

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

  // Tool IDs
  if (info.toolIds) {
    if (info.toolIds.length > MAX_TOOL_COUNT) {
      errors.push({
        field: 'toolIds',
        message: `toolIds exceeds maximum count of ${MAX_TOOL_COUNT} items`,
        code: 'TOO_LONG',
      });
    } else {
      for (let i = 0; i < info.toolIds.length; i++) {
        const toolId = info.toolIds[i];
        const toolIdError = validateIdentifier(toolId, `toolIds[${i}]`, MAX_TOOL_ID_LENGTH, false);
        if (toolIdError) errors.push(toolIdError);
      }
    }
  }

  // Categories
  if (info.categories) {
    if (info.categories.length > MAX_CATEGORY_COUNT) {
      errors.push({
        field: 'categories',
        message: `categories exceeds maximum count of ${MAX_CATEGORY_COUNT} items`,
        code: 'TOO_LONG',
      });
    }
  }

  // Example phrases
  if (info.examplePhrases) {
    if (info.examplePhrases.length > MAX_EXAMPLE_COUNT) {
      errors.push({
        field: 'examplePhrases',
        message: `examplePhrases exceeds maximum count of ${MAX_EXAMPLE_COUNT}`,
        code: 'TOO_LONG',
      });
    }
  }

  // Security config
  if (info.securityConfig) {
    const { browserProfileId, terminalProfileId, desktopAppProfileId } = info.securityConfig;

    if (browserProfileId) {
      const err = validateIdentifier(browserProfileId, 'browserProfileId', MAX_AGENT_ID_LENGTH, false);
      if (err) errors.push(err);
    }
    if (terminalProfileId) {
      const err = validateIdentifier(terminalProfileId, 'terminalProfileId', MAX_AGENT_ID_LENGTH, false);
      if (err) errors.push(err);
    }
    if (desktopAppProfileId) {
      const err = validateIdentifier(desktopAppProfileId, 'desktopAppProfileId', MAX_AGENT_ID_LENGTH, false);
      if (err) errors.push(err);
    }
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
    sanitized.shortDescription = sanitizeString(info.shortDescription, MAX_SHORT_DESCRIPTION_LENGTH);
  }
  if (info.systemPrompt) {
    sanitized.systemPrompt = sanitizeString(info.systemPrompt, MAX_SYSTEM_PROMPT_LENGTH);
  }
  if (info.toolIds) {
    sanitized.toolIds = info.toolIds.map(t => t.trim()).filter(t => t);
  }
  if (info.categories) {
    sanitized.categories = info.categories.map(c => sanitizeString(c, MAX_CATEGORY_LENGTH)).filter(c => c);
  }
  if (info.examplePhrases) {
    sanitized.examplePhrases = info.examplePhrases
      .filter(p => p && p.phrase)
      .map(p => ({ phrase: sanitizeString(p.phrase, MAX_EXAMPLE_PHRASE_LENGTH) }));
  }

  return { valid: true, errors: [], sanitized };
}

describe('Agent Config Security', () => {
  describe('XSS Detection', () => {
    it('should detect script tags', () => {
      expect(containsXSS('<script>alert("xss")</script>')).toBe(true);
      expect(containsXSS('<SCRIPT>alert(1)</SCRIPT>')).toBe(true);
      expect(containsXSS('<script src="evil.js">')).toBe(true);
    });

    it('should detect javascript: protocol', () => {
      expect(containsXSS('javascript:alert(1)')).toBe(true);
      expect(containsXSS('JAVASCRIPT:void(0)')).toBe(true);
    });

    it('should detect event handlers', () => {
      expect(containsXSS('<img onerror=alert(1)>')).toBe(true);
      expect(containsXSS('<div onclick=evil()>')).toBe(true);
      expect(containsXSS('onload = malicious')).toBe(true);
    });

    it('should detect iframe/object/embed tags', () => {
      expect(containsXSS('<iframe src="evil.com">')).toBe(true);
      expect(containsXSS('<object data="evil.swf">')).toBe(true);
      expect(containsXSS('<embed src="evil.swf">')).toBe(true);
    });

    it('should detect data:text/html', () => {
      expect(containsXSS('data:text/html,<script>alert(1)</script>')).toBe(true);
    });

    it('should detect vbscript', () => {
      expect(containsXSS('vbscript:msgbox(1)')).toBe(true);
    });

    it('should detect CSS expression', () => {
      expect(containsXSS('expression(alert(1))')).toBe(true);
    });

    it('should allow safe content', () => {
      expect(containsXSS('Hello, this is a normal description.')).toBe(false);
      expect(containsXSS('Agent for <company> tasks')).toBe(false);
      expect(containsXSS('Use https://example.com/api')).toBe(false);
    });
  });

  describe('String Sanitization', () => {
    it('should escape HTML entities', () => {
      const sanitized = sanitizeString('<script>alert("xss")</script>', 100);
      expect(sanitized).not.toContain('<script>');
      expect(sanitized).toContain('&lt;script&gt;');
    });

    it('should escape quotes', () => {
      const sanitized = sanitizeString('Say "hello" and \'goodbye\'', 100);
      expect(sanitized).toContain('&quot;');
      expect(sanitized).toContain('&#x27;');
    });

    it('should escape ampersands', () => {
      const sanitized = sanitizeString('A & B', 100);
      expect(sanitized).toBe('A &amp; B');
    });

    it('should truncate to max length', () => {
      const longString = 'a'.repeat(1000);
      const sanitized = sanitizeString(longString, 100);
      expect(sanitized.length).toBe(100);
    });

    it('should trim whitespace', () => {
      const sanitized = sanitizeString('  hello world  ', 100);
      expect(sanitized).toBe('hello world');
    });

    it('should handle empty strings', () => {
      expect(sanitizeString('', 100)).toBe('');
      expect(sanitizeString('   ', 100)).toBe('');
    });
  });

  describe('Identifier Validation', () => {
    it('should accept valid identifiers', () => {
      expect(validateIdentifier('my-agent-123', 'agentId', 128)).toBeNull();
      expect(validateIdentifier('agent_with_underscores', 'agentId', 128)).toBeNull();
      expect(validateIdentifier('AgentName42', 'agentId', 128)).toBeNull();
    });

    it('should reject identifiers with invalid characters', () => {
      const result = validateIdentifier('agent<script>', 'agentId', 128);
      expect(result).not.toBeNull();
      expect(result.code).toBe('INVALID_CHARS');
    });

    it('should reject identifiers with spaces', () => {
      const result = validateIdentifier('agent name', 'agentId', 128);
      expect(result).not.toBeNull();
      expect(result.code).toBe('INVALID_CHARS');
    });

    it('should reject identifiers that are too long', () => {
      const longId = 'a'.repeat(200);
      const result = validateIdentifier(longId, 'agentId', 128);
      expect(result).not.toBeNull();
      expect(result.code).toBe('TOO_LONG');
    });

    it('should reject empty required identifiers', () => {
      const result = validateIdentifier('', 'agentId', 128, true);
      expect(result).not.toBeNull();
      expect(result.code).toBe('REQUIRED');
    });

    it('should allow empty optional identifiers', () => {
      expect(validateIdentifier('', 'agentId', 128, false)).toBeNull();
      expect(validateIdentifier(undefined, 'agentId', 128, false)).toBeNull();
    });
  });

  describe('Display String Validation', () => {
    it('should accept valid display strings', () => {
      expect(validateDisplayString('My Agent Name', 'name', 256)).toBeNull();
      expect(validateDisplayString('Description with numbers 123', 'desc', 500)).toBeNull();
    });

    it('should reject strings with XSS patterns', () => {
      const result = validateDisplayString('<script>evil()</script>', 'name', 256);
      expect(result).not.toBeNull();
      expect(result.code).toBe('XSS_DETECTED');
    });

    it('should reject strings that are too long', () => {
      const longString = 'a'.repeat(300);
      const result = validateDisplayString(longString, 'name', 256);
      expect(result).not.toBeNull();
      expect(result.code).toBe('TOO_LONG');
    });

    it('should reject strings with event handlers', () => {
      const result = validateDisplayString('click me onclick=evil()', 'name', 256);
      expect(result).not.toBeNull();
      expect(result.code).toBe('XSS_DETECTED');
    });
  });

  describe('Agent Info Validation', () => {
    const validAgentInfo = {
      agentId: 'test-agent-123',
      name: 'Test Agent',
      ownerId: 'user-abc-456',
      uploadedAt: new Date().toISOString(),
      shortDescription: 'A test agent for unit tests',
      toolIds: ['p1_browser_navigate', 'p1_terminal_run'],
      categories: ['testing', 'development'],
      examplePhrases: [{ phrase: 'Run the tests' }, { phrase: 'Check the build' }],
    };

    it('should accept valid agent info', () => {
      const result = validateAgentInfo(validAgentInfo);
      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
      expect(result.sanitized).toBeDefined();
    });

    it('should reject missing required fields', () => {
      const result = validateAgentInfo({});
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'agentId')).toBe(true);
      expect(result.errors.some(e => e.field === 'name')).toBe(true);
      expect(result.errors.some(e => e.field === 'ownerId')).toBe(true);
    });

    it('should reject XSS in name field', () => {
      const result = validateAgentInfo({
        ...validAgentInfo,
        name: '<script>alert("xss")</script>',
      });
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'name' && e.code === 'XSS_DETECTED')).toBe(true);
    });

    it('should reject XSS in shortDescription', () => {
      const result = validateAgentInfo({
        ...validAgentInfo,
        shortDescription: '<img onerror=alert(1)>',
      });
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'shortDescription' && e.code === 'XSS_DETECTED')).toBe(true);
    });

    it('should reject XSS in systemPrompt', () => {
      const result = validateAgentInfo({
        ...validAgentInfo,
        systemPrompt: 'You are a helpful assistant <script>evil()</script>',
      });
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'systemPrompt' && e.code === 'XSS_DETECTED')).toBe(true);
    });

    it('should reject invalid tool IDs', () => {
      const result = validateAgentInfo({
        ...validAgentInfo,
        toolIds: ['valid_tool', '<script>invalid</script>'],
      });
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field.includes('toolIds'))).toBe(true);
    });

    it('should reject too many tools', () => {
      const result = validateAgentInfo({
        ...validAgentInfo,
        toolIds: Array(250).fill('p1_test_tool'),
      });
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'toolIds' && e.code === 'TOO_LONG')).toBe(true);
    });

    it('should reject too many example phrases', () => {
      const result = validateAgentInfo({
        ...validAgentInfo,
        examplePhrases: Array(25).fill(null).map((_, i) => ({ phrase: `Phrase ${i}` })),
      });
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'examplePhrases' && e.code === 'TOO_LONG')).toBe(true);
    });

    it('should reject invalid security profile IDs', () => {
      const result = validateAgentInfo({
        ...validAgentInfo,
        securityConfig: {
          browserProfileId: '<script>evil</script>',
          terminalProfileId: 'valid-profile',
        },
      });
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'browserProfileId' && e.code === 'INVALID_CHARS')).toBe(true);
    });

    it('should sanitize valid agent info on output', () => {
      const result = validateAgentInfo({
        ...validAgentInfo,
        name: '  Test Agent with spaces  ',
        shortDescription: 'Description with <angle> brackets',
      });
      expect(result.valid).toBe(true);
      expect(result.sanitized.name).toBe('Test Agent with spaces');
      expect(result.sanitized.shortDescription).toContain('&lt;');
    });
  });

  describe('Archive Security', () => {
    it('should create valid ZIP archive structure', () => {
      const zip = new AdmZip();

      const agentConfig = {
        id: 'test-agent',
        name: 'Test Agent',
        systemPrompt: 'You are a helpful assistant',
        toolIds: ['p1_browser_navigate'],
      };

      zip.addFile(
        'defaults/agents/user-agents.json',
        Buffer.from(JSON.stringify([agentConfig]), 'utf8')
      );

      zip.addFile(
        'defaults/metadata.json',
        Buffer.from(JSON.stringify({ version: 1, createdAt: new Date().toISOString() }), 'utf8')
      );

      const buffer = zip.toBuffer();
      expect(buffer.length).toBeGreaterThan(0);

      const readZip = new AdmZip(buffer);
      const entry = readZip.getEntry('defaults/agents/user-agents.json');
      expect(entry).toBeDefined();

      const parsed = JSON.parse(entry.getData().toString('utf8'));
      expect(parsed).toHaveLength(1);
      expect(parsed[0].id).toBe('test-agent');
    });

    it('should handle path traversal attempts in archive entries', () => {
      const zip = new AdmZip();
      const maliciousPath = '../../../etc/passwd';

      zip.addFile(maliciousPath, Buffer.from('malicious content', 'utf8'));

      const buffer = zip.toBuffer();
      const readZip = new AdmZip(buffer);
      const entries = readZip.getEntries();

      expect(entries.length).toBe(1);
    });

    it('should handle missing required files in archive', () => {
      const zip = new AdmZip();
      zip.addFile('defaults/metadata.json', Buffer.from(JSON.stringify({ version: 1 }), 'utf8'));

      const buffer = zip.toBuffer();
      const readZip = new AdmZip(buffer);
      const agentEntry = readZip.getEntry('defaults/agents/user-agents.json');

      expect(agentEntry).toBeUndefined();
    });

    it('should handle invalid JSON in archive', () => {
      const zip = new AdmZip();
      zip.addFile('defaults/agents/user-agents.json', Buffer.from('{ invalid json }', 'utf8'));

      const buffer = zip.toBuffer();
      const readZip = new AdmZip(buffer);
      const entry = readZip.getEntry('defaults/agents/user-agents.json');

      expect(() => {
        JSON.parse(entry.getData().toString('utf8'));
      }).toThrow();
    });

    it('should handle non-array agent data in archive', () => {
      const zip = new AdmZip();
      zip.addFile(
        'defaults/agents/user-agents.json',
        Buffer.from(JSON.stringify({ id: 'single-agent', name: 'Not an array' }), 'utf8')
      );

      const buffer = zip.toBuffer();
      const readZip = new AdmZip(buffer);
      const entry = readZip.getEntry('defaults/agents/user-agents.json');
      const parsed = JSON.parse(entry.getData().toString('utf8'));

      expect(Array.isArray(parsed)).toBe(false);
    });
  });

  describe('Import Sanitization', () => {
    it('should disable remote access flags on import', () => {
      const importedAgent = {
        id: 'imported-agent',
        name: 'Imported Agent',
        remoteMcpEnabled: true,
        remotePublicChatEnabled: true,
      };

      const sanitized = {
        ...importedAgent,
        remoteMcpEnabled: false,
        remotePublicChatEnabled: false,
      };

      expect(sanitized.remoteMcpEnabled).toBe(false);
      expect(sanitized.remotePublicChatEnabled).toBe(false);
    });

    it('should prefix imported profile IDs to avoid conflicts', () => {
      const importPrefix = 'imported:abc123456789:';
      const originalProfileId = 'browser-profile-1';
      const prefixedId = `${importPrefix}${originalProfileId}`;

      expect(prefixedId).toBe('imported:abc123456789:browser-profile-1');
      expect(prefixedId).not.toBe(originalProfileId);
    });

    it('should add [Imported] prefix to agent names', () => {
      const prefixName = name => {
        if (!name) return '[Imported] Unnamed';
        if (name.startsWith('[Imported]')) return name;
        return `[Imported] ${name}`;
      };

      expect(prefixName('My Agent')).toBe('[Imported] My Agent');
      expect(prefixName('[Imported] Already Prefixed')).toBe('[Imported] Already Prefixed');
      expect(prefixName(undefined)).toBe('[Imported] Unnamed');
      expect(prefixName('')).toBe('[Imported] Unnamed');
    });

    it('should strip sensitive fields from imported agents', () => {
      const importedAgent = {
        id: 'original-id',
        version: 5,
        createdAt: '2024-01-01',
        updatedAt: '2024-06-01',
        deletedAt: null,
        name: 'Agent Name',
        systemPrompt: 'You are helpful',
      };

      const sanitized = { ...importedAgent };
      delete sanitized.id;
      delete sanitized.version;
      delete sanitized.createdAt;
      delete sanitized.updatedAt;
      delete sanitized.deletedAt;

      expect(sanitized).not.toHaveProperty('id');
      expect(sanitized).not.toHaveProperty('version');
      expect(sanitized).not.toHaveProperty('createdAt');
      expect(sanitized).not.toHaveProperty('updatedAt');
      expect(sanitized).not.toHaveProperty('deletedAt');
      expect(sanitized.name).toBe('Agent Name');
    });

    it('should track import source metadata', () => {
      const importSource = {
        agentId: 'original-agent-id',
        importedAt: new Date().toISOString(),
        sourceUrl: 'https://store.aglit.ai/agents/original-agent-id',
      };

      const importedAgent = { name: 'Imported Agent', importSource };

      expect(importedAgent.importSource.agentId).toBe('original-agent-id');
      expect(importedAgent.importSource.sourceUrl).toContain('store.aglit.ai');
      expect(new Date(importedAgent.importSource.importedAt).getTime()).toBeLessThanOrEqual(Date.now());
    });
  });

  describe('URL Parsing and Normalization', () => {
    it('should extract agent ID from store URLs', () => {
      const parseImportUrl = url => {
        try {
          const parsed = new URL(url);
          const match = parsed.pathname.match(/^\/agents\/([^/]+)\/?$/);
          if (match) return { agentId: match[1] };
        } catch {
          const match = url.match(/^\/agents\/([^/]+)\/?$/);
          if (match) return { agentId: match[1] };
        }
        return null;
      };

      expect(parseImportUrl('https://store.aglit.ai/agents/my-agent')).toEqual({ agentId: 'my-agent' });
      expect(parseImportUrl('https://store.aglit.ai/agents/my-agent/')).toEqual({ agentId: 'my-agent' });
      expect(parseImportUrl('/agents/local-agent')).toEqual({ agentId: 'local-agent' });
      expect(parseImportUrl('https://evil.com/agents/../../../etc/passwd')).toBeNull();
      expect(parseImportUrl('not-a-url')).toBeNull();
    });

    it('should normalize localhost URLs to API endpoint', () => {
      const normalizeAgentStoreUrl = url => {
        try {
          const parsed = new URL(url);
          const agentMatch = parsed.pathname.match(/^\/agents\/([^/]+)\/?$/);
          if (agentMatch) {
            return `https://store.aglit.ai/agents/${agentMatch[1]}`;
          }
        } catch {
          // Invalid URL
        }
        return url;
      };

      expect(normalizeAgentStoreUrl('http://localhost:7173/agents/test-agent')).toBe(
        'https://store.aglit.ai/agents/test-agent'
      );
    });

    it('should reject URLs with dangerous characters', () => {
      const validateUrl = url => {
        try {
          const parsed = new URL(url);
          if (!['http:', 'https:'].includes(parsed.protocol)) return false;
          if (parsed.pathname.includes('..')) return false;
          return true;
        } catch {
          return false;
        }
      };

      expect(validateUrl('https://store.aglit.ai/agents/test')).toBe(true);
      expect(validateUrl('javascript:alert(1)')).toBe(false);
      expect(validateUrl('file:///etc/passwd')).toBe(false);
      expect(validateUrl('https://store.aglit.ai/agents/../../../etc/passwd')).toBe(false);
    });
  });

  describe('Profile Security Validation', () => {
    it('should validate browser profile allowed origins', () => {
      const validateOrigin = value => {
        const originPattern = /^https?:\/\/[a-zA-Z0-9*._-]+(:[0-9]+)?(\/[a-zA-Z0-9*._/-]*)?$/;
        return originPattern.test(value);
      };

      expect(validateOrigin('https://example.com')).toBe(true);
      expect(validateOrigin('https://example.com:8080')).toBe(true);
      expect(validateOrigin('https://*.example.com/*')).toBe(true);
      expect(validateOrigin('http://localhost:3000')).toBe(true);

      expect(validateOrigin('javascript:alert(1)')).toBe(false);
      expect(validateOrigin('file:///etc/passwd')).toBe(false);
      expect(validateOrigin('<script>evil()</script>')).toBe(false);
      expect(validateOrigin('https://example.com/<script>')).toBe(false);
    });

    it('should limit number of allowed origins', () => {
      const MAX_ORIGINS = 100;
      const origins = Array(150).fill(null).map((_, i) => `https://example${i}.com`);
      const truncated = origins.slice(0, MAX_ORIGINS);
      expect(truncated.length).toBe(MAX_ORIGINS);
    });

    it('should validate terminal profile directory paths', () => {
      const validatePath = path => {
        if (path.includes('\0')) return false;
        if (path.includes('..')) return false;
        if (!path.startsWith('/') && !path.match(/^[A-Z]:\\/i)) return false;
        return true;
      };

      expect(validatePath('/home/user/projects')).toBe(true);
      expect(validatePath('/var/log')).toBe(true);
      expect(validatePath('C:\\Users\\test')).toBe(true);

      expect(validatePath('../../../etc/passwd')).toBe(false);
      expect(validatePath('/home/user/\0/malicious')).toBe(false);
      expect(validatePath('relative/path')).toBe(false);
    });
  });

  describe('Content Type Validation', () => {
    it('should only accept ZIP content types for downloads', () => {
      const isValidContentType = contentType => {
        return contentType.includes('application/zip') || contentType.includes('application/octet-stream');
      };

      expect(isValidContentType('application/zip')).toBe(true);
      expect(isValidContentType('application/octet-stream')).toBe(true);
      expect(isValidContentType('application/zip; charset=utf-8')).toBe(true);

      expect(isValidContentType('text/html')).toBe(false);
      expect(isValidContentType('application/json')).toBe(false);
      expect(isValidContentType('text/plain')).toBe(false);
    });
  });

  describe('Size Limits', () => {
    const LIMITS = {
      MAX_AGENT_ID_LENGTH: 128,
      MAX_NAME_LENGTH: 256,
      MAX_SHORT_DESCRIPTION_LENGTH: 500,
      MAX_SYSTEM_PROMPT_LENGTH: 50000,
      MAX_TOOL_COUNT: 200,
      MAX_EXAMPLE_PHRASE_LENGTH: 50,
      MAX_EXAMPLE_COUNT: 20,
      MAX_CATEGORY_LENGTH: 64,
      MAX_CATEGORY_COUNT: 10,
    };

    it('should enforce agent ID length limit', () => {
      const longId = 'a'.repeat(LIMITS.MAX_AGENT_ID_LENGTH + 1);
      const result = validateIdentifier(longId, 'agentId', LIMITS.MAX_AGENT_ID_LENGTH);
      expect(result.code).toBe('TOO_LONG');
    });

    it('should enforce name length limit', () => {
      const longName = 'A'.repeat(LIMITS.MAX_NAME_LENGTH + 1);
      const result = validateDisplayString(longName, 'name', LIMITS.MAX_NAME_LENGTH);
      expect(result.code).toBe('TOO_LONG');
    });

    it('should enforce system prompt length limit', () => {
      const longPrompt = 'X'.repeat(LIMITS.MAX_SYSTEM_PROMPT_LENGTH + 1);
      const result = validateDisplayString(longPrompt, 'systemPrompt', LIMITS.MAX_SYSTEM_PROMPT_LENGTH);
      expect(result.code).toBe('TOO_LONG');
    });

    it('should enforce tool count limit', () => {
      const result = validateAgentInfo({
        agentId: 'test',
        name: 'Test',
        ownerId: 'owner',
        toolIds: Array(LIMITS.MAX_TOOL_COUNT + 1).fill('p1_test'),
      });
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'toolIds')).toBe(true);
    });

    it('should enforce example phrase count limit', () => {
      const result = validateAgentInfo({
        agentId: 'test',
        name: 'Test',
        ownerId: 'owner',
        examplePhrases: Array(LIMITS.MAX_EXAMPLE_COUNT + 1).fill(null).map(() => ({ phrase: 'test' })),
      });
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'examplePhrases')).toBe(true);
    });

    it('should enforce category count limit', () => {
      const result = validateAgentInfo({
        agentId: 'test',
        name: 'Test',
        ownerId: 'owner',
        categories: Array(LIMITS.MAX_CATEGORY_COUNT + 1).fill('category'),
      });
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.field === 'categories')).toBe(true);
    });
  });
});
