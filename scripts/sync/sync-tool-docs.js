#!/usr/bin/env node
/**
 * sync-tool-docs.js
 *
 * Generates markdown documentation files from YAML source of truth.
 * The YAML files in packages/types/schema/docs/ are the SSOT.
 *
 * Usage:
 *   node scripts/sync/sync-tool-docs.js
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const rootDir = path.resolve(__dirname, '..', '..');
const docsSchemaDir = path.join(rootDir, 'packages/types/schema/docs');

/**
 * Generate markdown from a documentation entry
 */
function generateMarkdown(doc) {
  const lines = [];

  // Title
  lines.push(`# ${doc.title}`);
  lines.push('');

  // Overview
  if (doc.overview) {
    lines.push('## Overview');
    lines.push('');
    lines.push(doc.overview.trim());
    lines.push('');
  }

  // Configuration fields table
  if (doc.configurationFields && doc.configurationFields.length > 0) {
    lines.push('Key configuration fields:');
    lines.push('');
    lines.push('| Field | Description |');
    lines.push('| --- | --- |');
    for (const field of doc.configurationFields) {
      lines.push(`| \`${field.field}\` | ${field.description} |`);
    }
    lines.push('');
  }

  // Notes
  if (doc.notes) {
    lines.push(doc.notes.trim());
    lines.push('');
  }

  // Sections
  if (doc.sections) {
    for (const section of doc.sections) {
      lines.push(`## ${section.name}`);
      lines.push('');

      if (section.content) {
        lines.push(section.content.trim());
        lines.push('');
      }

      // Environment variables table
      if (section.environmentVariables && section.environmentVariables.length > 0) {
        lines.push('| Variable | Description |');
        lines.push('| --- | --- |');
        for (const envVar of section.environmentVariables) {
          lines.push(`| \`${envVar.variable}\` | ${envVar.description} |`);
        }
        lines.push('');
      }

      // Examples
      if (section.examples) {
        for (const example of section.examples) {
          if (example.name) {
            lines.push(`### ${example.name}`);
            lines.push('');
          }
          if (example.description) {
            lines.push(example.description.trim());
            lines.push('');
          }
          if (example.code) {
            lines.push(`\`\`\`${example.language || ''}`);
            lines.push(example.code.trim());
            lines.push('```');
            lines.push('');
          }
        }
      }

      // Post content
      if (section.postContent) {
        lines.push(section.postContent.trim());
        lines.push('');
      }
    }
  }

  // Checklist
  if (doc.checklist && doc.checklist.length > 0) {
    lines.push('## Checklist');
    lines.push('');
    for (const item of doc.checklist) {
      lines.push(`- ${item}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Process all YAML files in the docs schema directory
 */
function syncDocs() {
  if (!fs.existsSync(docsSchemaDir)) {
    console.log(`[sync-tool-docs] No docs schema directory found at ${docsSchemaDir}`);
    return;
  }

  const yamlFiles = fs.readdirSync(docsSchemaDir).filter(f => f.endsWith('.yaml') || f.endsWith('.yml'));

  let totalDocs = 0;

  for (const yamlFile of yamlFiles) {
    const yamlPath = path.join(docsSchemaDir, yamlFile);
    const content = fs.readFileSync(yamlPath, 'utf-8');
    const docs = yaml.load(content);

    for (const [key, doc] of Object.entries(docs)) {
      if (!doc.outputPath) {
        console.warn(`[sync-tool-docs] Skipping ${key}: no outputPath specified`);
        continue;
      }

      const outputPath = path.join(rootDir, doc.outputPath);
      const outputDir = path.dirname(outputPath);

      // Ensure output directory exists
      if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true });
      }

      const markdown = generateMarkdown(doc);
      fs.writeFileSync(outputPath, markdown);
      console.log(`[sync-tool-docs] Generated ${doc.outputPath}`);
      totalDocs++;
    }
  }

  console.log(`[sync-tool-docs] Generated ${totalDocs} documentation files.`);
}

// Run
syncDocs();
