#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const googleToolsPath = path.join(__dirname, '../packages/desktop-app/api/src/services/tool/tools/providers/google');

function updateFile(filePath) {
  const content = fs.readFileSync(filePath, 'utf-8');

  // Check if file has toolId property
  if (!content.includes('protected readonly toolId')) {
    return false;
  }

  let updated = false;
  let newContent = content;

  // Extract current toolId
  const toolIdMatch = content.match(/protected readonly toolId = '([^']+)';/);
  if (toolIdMatch) {
    const currentId = toolIdMatch[1];
    if (!currentId.startsWith('p1_')) {
      const newId = `p1_google_${currentId}`;
      newContent = newContent.replace(`protected readonly toolId = '${currentId}';`, `protected readonly toolId = '${newId}';`);
      console.log(`  toolId: ${currentId} -> ${newId}`);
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
      console.log(`\nProcessing: ${path.relative(googleToolsPath, filePath)}`);
      if (updateFile(filePath)) {
        count++;
      }
    }
  }

  return count;
}

console.log('Updating Google tool IDs to use p1_google_ prefix...\n');
const updated = walkDir(googleToolsPath);
console.log(`\n✅ Updated ${updated} Google tool files`);
