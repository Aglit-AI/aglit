/**
 * Example: OpenAI-compatible STT Provider
 *
 * This example demonstrates how to implement a custom STT provider
 * that connects to an OpenAI-compatible Whisper API.
 *
 * Usage:
 *   OPENAI_API_KEY=sk-xxx node openai-stt-provider.mjs
 *
 * Or run as HTTP server:
 *   OPENAI_API_KEY=sk-xxx node openai-stt-provider.mjs --server --port 8081
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// =============================================================================
// Configuration
// =============================================================================

const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const OPENAI_BASE_URL = process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';

const MODEL_CATALOG = {
  providerId: 'openai-stt',
  displayName: 'OpenAI Whisper',
  version: '1.0.0',
  description: 'OpenAI Whisper Speech-to-Text API integration',
  capabilities: ['stt'],
  models: {
    stt: [
      {
        id: 'whisper-1',
        displayName: 'Whisper v1',
        languages: [
          'en', 'es', 'fr', 'de', 'it', 'pt', 'ru', 'ja', 'ko', 'zh',
          'ar', 'hi', 'nl', 'pl', 'tr', 'vi', 'th', 'id', 'ms', 'fil',
        ],
        supportsDiarization: false,
        supportsTimestamps: true,
        supportsStreaming: false,
        supportedFormats: ['wav', 'mp3', 'webm', 'ogg', 'flac', 'm4a'],
        maxDurationSeconds: 7200, // 2 hours
        isDefault: true,
      },
    ],
  },
};

// =============================================================================
// STT Provider Implementation
// =============================================================================

/**
 * Transcribe audio using OpenAI Whisper API
 */
async function transcribe(request) {
  const {
    audio,        // base64 audio data
    audioUrl,     // or URL to audio file
    audioFormat = 'wav',
    modelId = 'whisper-1',
    language,
    timestamps = 'segment',
    prompt,
  } = request;

  if (!OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY environment variable is required');
  }

  // Get audio data
  let audioBuffer;
  if (audio) {
    audioBuffer = Buffer.from(audio, 'base64');
  } else if (audioUrl) {
    const response = await fetch(audioUrl);
    if (!response.ok) {
      throw new Error(`Failed to fetch audio: ${response.status}`);
    }
    audioBuffer = Buffer.from(await response.arrayBuffer());
  } else {
    throw new Error('Either audio (base64) or audioUrl is required');
  }

  // Create temporary file for multipart upload
  const tempDir = os.tmpdir();
  const tempFile = path.join(tempDir, `audio-${Date.now()}.${audioFormat}`);
  fs.writeFileSync(tempFile, audioBuffer);

  try {
    // Build form data
    const formData = new FormData();
    formData.append('file', new Blob([audioBuffer]), `audio.${audioFormat}`);
    formData.append('model', modelId);

    if (language) {
      formData.append('language', language);
    }
    if (prompt) {
      formData.append('prompt', prompt);
    }
    if (timestamps === 'word') {
      formData.append('timestamp_granularities[]', 'word');
      formData.append('timestamp_granularities[]', 'segment');
      formData.append('response_format', 'verbose_json');
    } else if (timestamps === 'segment') {
      formData.append('response_format', 'verbose_json');
    } else {
      formData.append('response_format', 'json');
    }

    const response = await fetch(`${OPENAI_BASE_URL}/audio/transcriptions`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${OPENAI_API_KEY}`,
      },
      body: formData,
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`OpenAI API error: ${response.status} ${error}`);
    }

    const result = await response.json();

    // Transform to our response format
    const transcribeResponse = {
      text: result.text,
      language: result.language,
      durationSeconds: result.duration,
    };

    // Add segments if available
    if (result.segments) {
      transcribeResponse.segments = result.segments.map((seg, i) => ({
        text: seg.text,
        start: seg.start,
        end: seg.end,
        confidence: seg.no_speech_prob ? 1 - seg.no_speech_prob : undefined,
        words: seg.words?.map(w => ({
          word: w.word,
          start: w.start,
          end: w.end,
        })),
      }));
    }

    return transcribeResponse;
  } finally {
    // Clean up temp file
    try {
      fs.unlinkSync(tempFile);
    } catch (e) {
      // Ignore cleanup errors
    }
  }
}

// =============================================================================
// HTTP Server Mode
// =============================================================================

function createServer(port) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);

    // CORS headers
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      // GET /v1/models - Return model catalog
      if (req.method === 'GET' && url.pathname === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(MODEL_CATALOG));
        return;
      }

      // POST /v1/stt/transcribe - Transcribe audio
      if (req.method === 'POST' && url.pathname === '/v1/stt/transcribe') {
        const contentType = req.headers['content-type'] || '';

        let request;
        if (contentType.startsWith('application/json')) {
          const body = await readBody(req);
          request = JSON.parse(body);
        } else if (contentType.startsWith('audio/')) {
          // Binary audio upload
          const audioBuffer = await readBinaryBody(req);
          const format = contentType.split('/')[1] || 'wav';
          request = {
            audio: audioBuffer.toString('base64'),
            audioFormat: format,
          };
        } else {
          throw new Error('Unsupported content type');
        }

        const result = await transcribe(request);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      // Health check
      if (req.method === 'GET' && url.pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', provider: MODEL_CATALOG.providerId }));
        return;
      }

      // 404 for unknown routes
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    } catch (error) {
      console.error('Request error:', error);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: error.message }));
    }
  });

  server.listen(port, () => {
    console.log(`OpenAI STT Provider listening on http://localhost:${port}`);
    console.log('');
    console.log('Endpoints:');
    console.log(`  GET  /v1/models          - Model catalog`);
    console.log(`  POST /v1/stt/transcribe  - Transcribe audio`);
    console.log(`  GET  /health             - Health check`);
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString()));
    req.on('error', reject);
  });
}

function readBinaryBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// =============================================================================
// CLI Mode
// =============================================================================

async function runCli() {
  // Read request from stdin
  const stdin = await new Promise((resolve) => {
    let data = '';
    process.stdin.on('data', chunk => data += chunk);
    process.stdin.on('end', () => resolve(data));
  });

  const request = JSON.parse(stdin);

  // Determine action based on request
  if (request.action === 'list_models') {
    console.log(JSON.stringify(MODEL_CATALOG));
  } else if (request.action === 'transcribe' || request.audio || request.audioUrl) {
    const result = await transcribe(request);
    console.log(JSON.stringify(result));
  } else {
    console.error(JSON.stringify({ error: 'Unknown action' }));
    process.exit(1);
  }
}

// =============================================================================
// Entry Point
// =============================================================================

const args = process.argv.slice(2);

if (args.includes('--server')) {
  const portIndex = args.indexOf('--port');
  const port = portIndex >= 0 ? parseInt(args[portIndex + 1], 10) : 8081;
  createServer(port);
} else if (args.includes('--help')) {
  console.log(`
OpenAI STT Provider - Aglit Model SPI Example

Usage:
  node openai-stt-provider.mjs [options]

Options:
  --server         Run as HTTP server
  --port <port>    Server port (default: 8081)
  --help           Show this help message

Environment:
  OPENAI_API_KEY   Required. Your OpenAI API key.
  OPENAI_BASE_URL  Optional. Custom API base URL.

Examples:
  # Run as HTTP server
  OPENAI_API_KEY=sk-xxx node openai-stt-provider.mjs --server --port 8081

  # Run as CLI (stdin/stdout)
  echo '{"audioUrl":"https://example.com/audio.wav"}' | OPENAI_API_KEY=sk-xxx node openai-stt-provider.mjs
`);
} else {
  runCli().catch(err => {
    console.error(JSON.stringify({ error: err.message }));
    process.exit(1);
  });
}
