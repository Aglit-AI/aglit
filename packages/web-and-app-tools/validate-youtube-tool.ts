#!/usr/bin/env npx ts-node
/**
 * Validate YouTube transcription tool implementation
 */

import fs from 'fs';
import path from 'path';

async function validateYouTubeTool() {
  console.log('🎥 Validating YouTube transcription tool...\n');

  const toolDir = path.join(
    process.cwd(),
    'packages',
    'web-tools',
    'src',
    'tools',
    'custom_youtube'
  );

  try {
    // 1. Check main.ts exists and has get_transcription action
    console.log('1️⃣  Checking main.ts...');
    const mainTsPath = path.join(toolDir, 'main.ts');
    const mainTsContent = fs.readFileSync(mainTsPath, 'utf-8');

    if (!mainTsContent.includes("'get_transcription'")) {
      throw new Error('get_transcription action not found in main.ts');
    }

    if (!mainTsContent.includes('extractTranscription')) {
      throw new Error('extractTranscription function not found in main.ts');
    }

    if (!mainTsContent.includes('videoId') || !mainTsContent.includes('videoUrl')) {
      throw new Error('videoId/videoUrl parameters not found in main.ts');
    }

    console.log('   ✅ main.ts contains get_transcription implementation\n');

    // 2. Check compiled main.js
    console.log('2️⃣  Checking compiled main.js...');
    const mainJsPath = path.join(toolDir, 'main.js');
    const mainJsContent = fs.readFileSync(mainJsPath, 'utf-8');

    if (!mainJsContent.includes('get_transcription')) {
      throw new Error('get_transcription action not found in compiled main.js');
    }

    if (!mainJsContent.includes('extractTranscription')) {
      throw new Error('extractTranscription function not found in compiled main.js');
    }

    if (!mainJsContent.includes('videoUrl') || !mainJsContent.includes('videoId')) {
      throw new Error('videoUrl/videoId parameters not found in compiled main.js');
    }

    console.log('   ✅ main.js is properly compiled\n');

    // 3. Check OpenAPI spec
    console.log('3️⃣  Checking OpenAPI spec...');
    const specPath = path.join(
      process.cwd(),
      'packages',
      'web-and-app-tools',
      'specs',
      'custom_youtube.openapi.json'
    );
    const spec = JSON.parse(fs.readFileSync(specPath, 'utf-8'));

    if (!spec.components.schemas.YoutubeToolInput.properties.action.enum.includes('get_transcription')) {
      throw new Error('get_transcription not in OpenAPI action enum');
    }

    if (!spec.components.schemas.YoutubeToolInput.properties.videoUrl) {
      throw new Error('videoUrl parameter not in OpenAPI spec');
    }

    if (!spec.components.schemas.YoutubeToolInput.properties.videoId) {
      throw new Error('videoId parameter not in OpenAPI spec');
    }

    console.log('   ✅ OpenAPI spec includes get_transcription action\n');

    // 4. Check generated types
    console.log('4️⃣  Checking generated types...');
    const typesPath = path.join(toolDir, 'shared', 'action-tool-types.ts');
    const typesContent = fs.readFileSync(typesPath, 'utf-8');

    if (!typesContent.includes('"get_transcription"')) {
      throw new Error('get_transcription not in generated types');
    }

    if (!typesContent.includes('videoUrl') || !typesContent.includes('videoId')) {
      throw new Error('videoUrl/videoId not in generated types');
    }

    console.log('   ✅ Generated types are correct\n');

    // 5. Check metadata
    console.log('5️⃣  Checking tool metadata...');
    const metadataPath = path.join(toolDir, 'metadata.json');
    const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));

    if (!metadata.inputSchema.properties.videoUrl) {
      throw new Error('videoUrl not in metadata');
    }

    if (!metadata.inputSchema.properties.videoId) {
      throw new Error('videoId not in metadata');
    }

    console.log('   ✅ Tool metadata includes new parameters\n');

    // Summary
    console.log('✅ All validations passed!\n');
    console.log('📝 Implementation Summary:');
    console.log('   • Added get_transcription action to YouTube tool');
    console.log('   • Supports direct URLs: https://www.youtube.com/watch?v=VIDEO_ID');
    console.log('   • Supports video IDs: pHJIhxZEoxg');
    console.log('   • Supports search queries: "video query"');
    console.log('   • Extracts captions with timestamps in HH:MM:SS format');
    console.log('   • Returns transcription array with timestamp and text fields\n');

    console.log('🚀 Ready to test with actual YouTube videos!');
    console.log('   Run: npx ts-node packages/web-and-app-tools/test-youtube-transcription.ts');
  } catch (error) {
    console.error('\n❌ Validation failed:');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

validateYouTubeTool().catch(console.error);
