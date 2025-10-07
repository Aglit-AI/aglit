#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

// Get provider name and prefix from command line
const provider = process.argv[2];
const prefix = process.argv[3];

if (!provider || !prefix) {
  console.error('Usage: node update-tool-ids.js <provider-name> <prefix>');
  console.error('Example: node update-tool-ids.js browser 1p_browser');
  process.exit(1);
}

const toolsPath = path.join(__dirname, `../packages/desktop-app/api/src/services/tool/tools/providers/${provider}`);

if (!fs.existsSync(toolsPath)) {
  console.error(`Provider path not found: ${toolsPath}`);
  process.exit(1);
}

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
    if (!currentId.startsWith('1p_')) {
      const newId = `${prefix}_${currentId}`;
      newContent = newContent.replace(`return '${currentId}';`, `return '${newId}';`);
      console.log(`  ID: ${currentId} -> ${newId}`);
      updated = true;
    }
  }

  // For name, use the same ID (snake_case version)
  const nameMatch = content.match(/get name\(\): string \{[\s\S]*?return '([^']+)';/);
  if (nameMatch && idMatch) {
    const currentId = idMatch[1];
    const newId = currentId.startsWith('1p_') ? currentId : `${prefix}_${currentId}`;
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
      console.log(`\nProcessing: ${path.relative(toolsPath, filePath)}`);
      if (updateFile(filePath)) {
        count++;
      }
    }
  }

  return count;
}

console.log(`Updating ${provider} tool IDs to use ${prefix}_ prefix...\n`);
const updated = walkDir(toolsPath);
console.log(`\n✅ Updated ${updated} ${provider} tool files`);
