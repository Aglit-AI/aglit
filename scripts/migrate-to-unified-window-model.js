#!/usr/bin/env node

/**
 * Migration script: Unify to appId/windowId model
 *
 * Replacements:
 * - bundleId → appId (except in comments explaining the concept)
 * - browserId → windowId
 * - terminalId → windowId
 * - browser_id → windowId (snake_case)
 * - terminal_id → windowId (snake_case)
 *
 * Run with: node scripts/migrate-to-unified-window-model.js [--dry-run]
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const DRY_RUN = process.argv.includes('--dry-run');
const VERBOSE = process.argv.includes('--verbose');

// Directories to process
const SOURCE_DIRS = [
  'packages/desktop-app/api/src',
  'packages/desktop-app/src',
  'packages/types/src',
  'packages/web-app/src',
  'packages/mobile-app',
  'packages/public-api/src',
];

// Files/patterns to skip
const SKIP_PATTERNS = [
  /node_modules/,
  /\.d\.ts$/, // Skip declaration files, they'll be regenerated
  /dist\//,
  /build\//,
  /\.git\//,
  /\.next\//,
];

// Track statistics
const stats = {
  filesProcessed: 0,
  filesModified: 0,
  replacements: {
    bundleId: 0,
    browserId: 0,
    terminalId: 0,
    browser_id: 0,
    terminal_id: 0,
  },
  conflicts: [], // Files where both browserId and terminalId exist
};

/**
 * Check if file should be skipped
 */
function shouldSkip(filePath) {
  return SKIP_PATTERNS.some(pattern => pattern.test(filePath));
}

/**
 * Get all TypeScript/TSX files in directory recursively
 */
function getFiles(dir, files = []) {
  if (!fs.existsSync(dir)) return files;

  const entries = fs.readdirSync(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);

    if (shouldSkip(fullPath)) continue;

    if (entry.isDirectory()) {
      getFiles(fullPath, files);
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      files.push(fullPath);
    }
  }

  return files;
}

/**
 * Analyze file for potential conflicts
 */
function analyzeConflicts(content, filePath) {
  const hasBrowserId = /browserId/.test(content);
  const hasTerminalId = /terminalId/.test(content);

  if (hasBrowserId && hasTerminalId) {
    // Check if they're in the same interface/type definition
    const lines = content.split('\n');
    let inSameBlock = false;
    let blockStart = -1;
    let depth = 0;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      // Track brace depth
      const opens = (line.match(/\{/g) || []).length;
      const closes = (line.match(/\}/g) || []).length;

      if (depth === 0 && opens > 0) {
        blockStart = i;
      }

      depth += opens - closes;

      // Check if both are in current block
      if (depth > 0) {
        const blockContent = lines.slice(blockStart, i + 1).join('\n');
        if (/browserId/.test(blockContent) && /terminalId/.test(blockContent)) {
          inSameBlock = true;
          break;
        }
      }
    }

    if (inSameBlock) {
      return {
        hasConflict: true,
        reason: 'Both browserId and terminalId in same block - will both become windowId',
      };
    }
  }

  return { hasConflict: false };
}

/**
 * Remove duplicate property declarations in interfaces/types
 * e.g., if both browserId and terminalId become windowId, remove the duplicate
 */
function removeDuplicateProperties(content) {
  // Pattern to match interface or type blocks
  const lines = content.split('\n');
  const result = [];
  let inBlock = false;
  let blockDepth = 0;
  let seenProperties = new Set();
  let blockStartLine = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // Detect start of interface/type block
    if (/^(export\s+)?(interface|type)\s+\w+/.test(trimmed) && /{/.test(trimmed)) {
      inBlock = true;
      blockDepth = 1;
      seenProperties = new Set();
      blockStartLine = i;
      result.push(line);
      continue;
    }

    if (inBlock) {
      // Track brace depth
      const opens = (line.match(/\{/g) || []).length;
      const closes = (line.match(/\}/g) || []).length;
      blockDepth += opens - closes;

      // Check for property declaration: windowId?: string; or windowId: string;
      const propMatch = trimmed.match(/^(\w+)\s*[?]?\s*:/);
      if (propMatch && blockDepth === 1) {
        const propName = propMatch[1];
        if (seenProperties.has(propName)) {
          // Skip duplicate property line
          stats.duplicatesRemoved = (stats.duplicatesRemoved || 0) + 1;
          continue;
        }
        seenProperties.add(propName);
      }

      if (blockDepth === 0) {
        inBlock = false;
        seenProperties = new Set();
      }
    }

    result.push(line);
  }

  return result.join('\n');
}

/**
 * Process a single file
 */
function processFile(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  let modified = content;
  let fileModified = false;

  // Check for conflicts first
  const conflict = analyzeConflicts(content, filePath);
  if (conflict.hasConflict) {
    stats.conflicts.push({ file: filePath, reason: conflict.reason });
  }

  // Replacement patterns - order matters!
  const replacements = [
    // bundleId → appId (but not in comments that explain it's a macOS bundle identifier)
    {
      pattern: /\bbundleId\b/g,
      replacement: 'appId',
      key: 'bundleId',
      // Skip lines that are purely explanatory comments
      skipIf: (line) => /^\s*\*.*bundle identifier/i.test(line) || /^\s*\/\/.*bundle identifier/i.test(line),
    },
    // browserId → windowId
    {
      pattern: /\bbrowserId\b/g,
      replacement: 'windowId',
      key: 'browserId',
    },
    // terminalId → windowId
    {
      pattern: /\bterminalId\b/g,
      replacement: 'windowId',
      key: 'terminalId',
    },
    // browser_id → windowId (snake_case in schemas)
    {
      pattern: /\bbrowser_id\b/g,
      replacement: 'windowId',
      key: 'browser_id',
    },
    // terminal_id → windowId (snake_case in schemas)
    {
      pattern: /\bterminal_id\b/g,
      replacement: 'windowId',
      key: 'terminal_id',
    },
  ];

  // Process line by line to handle skipIf conditions
  const lines = modified.split('\n');
  const processedLines = lines.map((line, lineNum) => {
    let processedLine = line;

    for (const { pattern, replacement, key, skipIf } of replacements) {
      if (skipIf && skipIf(line)) continue;

      const matches = line.match(pattern);
      if (matches) {
        stats.replacements[key] += matches.length;
        processedLine = processedLine.replace(pattern, replacement);
        fileModified = true;
      }
    }

    return processedLine;
  });

  modified = processedLines.join('\n');

  // Remove duplicate property declarations that may have been created
  const beforeDedup = modified;
  modified = removeDuplicateProperties(modified);
  if (modified !== beforeDedup) {
    fileModified = true;
  }

  if (fileModified) {
    stats.filesModified++;

    if (!DRY_RUN) {
      fs.writeFileSync(filePath, modified, 'utf8');
    }

    if (VERBOSE || DRY_RUN) {
      console.log(`${DRY_RUN ? '[DRY-RUN] Would modify' : 'Modified'}: ${filePath}`);
    }
  }

  stats.filesProcessed++;
}

/**
 * Main function
 */
function main() {
  console.log('='.repeat(60));
  console.log('Migration: Unify to appId/windowId model');
  console.log('='.repeat(60));

  if (DRY_RUN) {
    console.log('\n🔍 DRY RUN MODE - No files will be modified\n');
  }

  // Collect all files
  const allFiles = [];
  for (const dir of SOURCE_DIRS) {
    const fullDir = path.join(process.cwd(), dir);
    const files = getFiles(fullDir);
    allFiles.push(...files);
  }

  console.log(`Found ${allFiles.length} TypeScript files to process\n`);

  // Process each file
  for (const file of allFiles) {
    processFile(file);
  }

  // Print results
  console.log('\n' + '='.repeat(60));
  console.log('Results');
  console.log('='.repeat(60));
  console.log(`Files processed: ${stats.filesProcessed}`);
  console.log(`Files modified: ${stats.filesModified}`);
  console.log('\nReplacements:');
  console.log(`  bundleId → appId: ${stats.replacements.bundleId}`);
  console.log(`  browserId → windowId: ${stats.replacements.browserId}`);
  console.log(`  terminalId → windowId: ${stats.replacements.terminalId}`);
  console.log(`  browser_id → windowId: ${stats.replacements.browser_id}`);
  console.log(`  terminal_id → windowId: ${stats.replacements.terminal_id}`);

  if (stats.duplicatesRemoved) {
    console.log(`\nDuplicate properties removed: ${stats.duplicatesRemoved}`);
  }

  if (stats.conflicts.length > 0) {
    console.log('\n⚠️  CONFLICTS DETECTED (manual review needed):');
    for (const { file, reason } of stats.conflicts) {
      console.log(`  ${file}`);
      console.log(`    → ${reason}`);
    }
  }

  if (!DRY_RUN && stats.filesModified > 0) {
    console.log('\n✅ Migration complete! Run `pnpm run type-check` to verify.');
  }
}

main();
