#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const IGNORE_CONFIG = path.join(ROOT, 'max-lines-ignore.json');
const MAX_LINES = 1000;

const IGNORED_PATHS = fs.existsSync(IGNORE_CONFIG)
  ? new Set(
      JSON.parse(fs.readFileSync(IGNORE_CONFIG, 'utf-8')).map(entry => entry.replace(/\\/g, '/'))
    )
  : new Set();

const violations = [];

function walk(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'dist-electron') {
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    const relativePath = path.relative(ROOT, fullPath);
    const normalizedRelativePath = relativePath.replace(/\\/g, '/');
    if (IGNORED_PATHS.has(normalizedRelativePath)) {
      continue;
    }
    if (entry.isDirectory()) {
      walk(fullPath);
      continue;
    }
    if (!/\.tsx?$/.test(entry.name)) {
      continue;
    }
    const content = fs.readFileSync(fullPath, 'utf-8');
    const lineCount = content.split(/\r?\n/).length;
    if (lineCount > MAX_LINES) {
      violations.push({ relativePath, lineCount });
    }
  }
}

walk(ROOT);

if (violations.length > 0) {
  console.error('❌ Max line check failed (limit %d lines):', MAX_LINES);
  for (const violation of violations) {
    console.error(`  - ${violation.relativePath} (${violation.lineCount} lines)`);
  }
  process.exit(1);
}

console.log('✅ Max line check passed (limit %d lines)', MAX_LINES);
