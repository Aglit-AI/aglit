#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const appleToolsPath = path.join(__dirname, '../packages/desktop-app/api/src/services/tool/tools/providers/apple/tools');

function updateFile(filePath) {
  const content = fs.readFileSync(filePath, 'utf-8');

  // Check if file has get id() method
  if (!content.includes('get id():')) {
    return false;
  }

  let updated = false;
  let newContent = content;

  // Extract current ID
  const idMatch = content.match(/get id\(\): string \{[\s\S]*?return '([^']+)';/);
  if (idMatch) {
    const currentId = idMatch[1];
    if (!currentId.startsWith('p1_')) {
      const newId = `p1_apple_${currentId}`;
      newContent = newContent.replace(`return '${currentId}';`, `return '${newId}';`);
      console.log(`  ID: ${currentId} -> ${newId}`);
      updated = true;
    }
  }

  // For name, use the same ID (snake_case version)
  const nameMatch = content.match(/get name\(\): string \{[\s\S]*?return '([^']+)';/);
  if (nameMatch && idMatch) {
    const currentId = idMatch[1];
    const newId = currentId.startsWith('p1_') ? currentId : `p1_apple_${currentId}`;
    const currentName = nameMatch[1];

    // Replace name with the snake_case ID version
    if (currentName !== newId) {
      newContent = newContent.replace(
        /get name\(\): string \{[\s\S]*?return '[^']+';/,
        `get name(): string {\n    return '${newId}';`
      );
      console.log(`  Name: ${currentName} -> ${newId}`);
      updated = true;
    }
  }

  if (updated) {
    fs.writeFileSync(filePath, newContent, 'utf-8');
    return true;
  }

  return false;
}

function walkDir(dir) {
  const files = fs.readdirSync(dir);
  let count = 0;

  for (const file of files) {
    const filePath = path.join(dir, file);
    const stat = fs.statSync(filePath);

    if (stat.isDirectory()) {
      count += walkDir(filePath);
    } else if (file.endsWith('.ts')) {
      console.log(`\nProcessing: ${path.relative(appleToolsPath, filePath)}`);
      if (updateFile(filePath)) {
        count++;
      }
    }
  }

  return count;
}

console.log('Updating Apple tool IDs to use p1_apple_ prefix...\n');
const updated = walkDir(appleToolsPath);
console.log(`\n✅ Updated ${updated} Apple tool files`);
